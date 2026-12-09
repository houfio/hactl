import { buildCommand, buildRouteMap, type FlagParametersForType } from '@stricli/core';
import { type } from 'arktype';
import { resolveActiveContext, type ActiveContext } from '../active.ts';
import { configHash } from '../config-store.ts';
import { printJson, type HactlContext } from '../context.ts';
import {
  AdminRequiredError,
  ConflictError,
  HaCommandError,
  HaError,
  NotFoundError,
  UsageError
} from '../errors.ts';
import { parseResult, readHa, withHa } from '../ha.ts';
import { redactData } from '../redact.ts';
import { compact, type ReadName } from '../resources.ts';
import { targetFingerprint } from '../snapshot.ts';
import type { HaSession } from '../ws.ts';
import { parseHash, requireDryRunOrHash } from './guard.ts';
import { adminHint } from './integration.ts';
import { relatedOf, renameKinds } from './related.ts';

const entityIdPattern = /^[a-z0-9_]+\.[a-z0-9_]+$/;

interface GuardFlags {
  readonly dryRun?: boolean;
  readonly ifHash?: string;
}

const guardFlags = {
  dryRun: {
    kind: 'boolean',
    optional: true,
    brief: 'Print the preview without writing'
  },
  ifHash: {
    kind: 'parsed',
    parse: parseHash,
    optional: true,
    brief: 'Approve the write with the hash a --dry-run printed',
    placeholder: 'sha256'
  }
} as const;

const kebab = (name: string): string => name.replaceAll(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** stricli parses an absent variadic flag to [], so "given" means a real value or true. */
const given = (value: unknown): boolean =>
  Array.isArray(value) ? value.length > 0 : value !== undefined && value !== false;

function refuseBoth(flags: Record<string, unknown>, ...pairs: readonly [string, string][]): void {
  for (const [a, b] of pairs) {
    if (given(flags[a]) && given(flags[b])) {
      throw new UsageError(`--${kebab(a)} and --${kebab(b)} cannot be combined`);
    }
  }
}

/** Registry reads are open to every token; only the writes are admin-only. */
async function sendRegistry(
  session: HaSession,
  active: ActiveContext,
  command: string,
  params: Record<string, unknown>
): Promise<unknown> {
  try {
    return await session.send(command, params);
  } catch (error) {
    if (error instanceof HaCommandError && error.haCode === 'unauthorized') {
      throw new AdminRequiredError(
        `Home Assistant refused the registry change: it needs an admin token`,
        adminHint(active)
      );
    }
    throw error;
  }
}

type Kind = 'area' | 'floor' | 'label' | 'entity' | 'device';
type Operation = 'create' | 'update' | 'delete';
type RawRecord = Record<string, unknown>;
type Triple = readonly [string, string, number | null];

const listRead: Record<Kind, ReadName> = {
  area: 'areaRegistry',
  floor: 'floorRegistry',
  label: 'labelRegistry',
  entity: 'entityRegistry',
  device: 'deviceRegistry'
};

/** One fresh list read: callers also use it to verify a write, so it is never cached. */
const listOf = (session: HaSession, active: ActiveContext, kind: Kind) =>
  readHa(session, active.token, listRead[kind]) as Promise<readonly RawRecord[]>;

/** Compare a requested value against a stored one; lists ignore HA's null alias markers. */
const sameField = (requested: unknown, current: unknown): boolean => {
  const norm = (v: unknown) =>
    Array.isArray(v) ? JSON.stringify([...v.filter((x) => x !== null)].sort()) : (v ?? null);
  return norm(requested) === norm(current);
};

const displayName: Record<string, string> = {
  name_by_user: 'name',
  floor_id: 'floor',
  area_id: 'area',
  hidden_by: 'hidden',
  disabled_by: 'disabled',
  new_entity_id: 'entity ID'
};

interface Verification {
  readonly after: RawRecord | null;
  readonly differing: readonly string[];
  readonly stillPresent?: boolean;
}

interface Plan {
  readonly operation: Operation;
  readonly kind: Kind;
  readonly id: string | null;
  readonly before: RawRecord | null;
  readonly after: RawRecord | null;
  readonly affected: Record<string, readonly string[]>;
  readonly entityId: { readonly new: string; readonly problem?: string } | undefined;
  readonly problem: string | undefined;
  readonly unavailable: readonly string[];
  readonly changed: boolean;
  readonly hash: string | undefined;
  readonly write:
    | { readonly command: string; readonly params: Record<string, unknown> }
    | undefined;
  readonly verify: (writeResult: unknown) => Promise<Verification>;
}

const plan = (
  init: Pick<
    Plan,
    'operation' | 'kind' | 'id' | 'before' | 'after' | 'changed' | 'hash' | 'write' | 'verify'
  > &
    Partial<Pick<Plan, 'affected' | 'entityId' | 'problem' | 'unavailable'>>
): Plan => ({
  affected: {},
  entityId: undefined,
  problem: undefined,
  unavailable: [],
  ...init
});

function hashOf(
  active: ActiveContext,
  kind: Kind,
  operation: Operation,
  id: string | null,
  request: Record<string, unknown>,
  modifiedAt: number | null,
  triples: readonly Triple[]
): string {
  return configHash([
    targetFingerprint(active.context),
    kind,
    operation,
    id,
    request,
    modifiedAt,
    [...triples].sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]))
  ]);
}

function requireRecord(
  records: readonly RawRecord[],
  idField: string,
  kind: string,
  id: string
): RawRecord {
  const record = records.find((candidate) => candidate[idField] === id);
  if (record === undefined) {
    throw new NotFoundError(`${kind} "${id}" does not exist`);
  }
  return record;
}

function checkRefs(
  refs: readonly { kind: Kind; id: string }[],
  registries: { get(kind: Kind): readonly RawRecord[] | undefined }
): void {
  for (const ref of refs) {
    const records = registries.get(ref.kind);
    if (records === undefined || !records.some((r) => r[idField[ref.kind]] === ref.id)) {
      throw new NotFoundError(`${ref.kind} "${ref.id}" does not exist`);
    }
  }
}

const idField: Record<Kind, string> = {
  area: 'area_id',
  floor: 'floor_id',
  label: 'label_id',
  entity: 'entity_id',
  device: 'id'
};

const modifiedAt = (record: RawRecord): number | null =>
  typeof record['modified_at'] === 'number' ? record['modified_at'] : null;

const tri = (kind: Kind, record: RawRecord): Triple => [
  kind,
  String(record[idField[kind]]),
  modifiedAt(record)
];

/** The records a delete clears, grouped by kind with sorted ids; also feeds the hash. */
function affectedOf(
  relevant: readonly Kind[],
  byId: (kind: Kind) => readonly RawRecord[]
): { affected: Record<string, readonly string[]>; triples: Triple[] } {
  const affected: Record<string, readonly string[]> = {};
  const triples: Triple[] = [];
  for (const kind of relevant) {
    const records = byId(kind);
    affected[kind] = records.map((r) => String(r[idField[kind]])).sort();
    triples.push(...records.map((r) => tri(kind, r)));
  }
  return { affected, triples };
}

/** Field-wise compare between the request and the stored record of the same keys. */
function diffFields(request: Record<string, unknown>, current: Record<string, unknown>): string[] {
  return Object.keys(request).filter((key) => !sameField(request[key], current[key]));
}

async function verifyListRecord(
  session: HaSession,
  active: ActiveContext,
  kind: Kind,
  id: string,
  request: Record<string, unknown>,
  storedFields: (record: RawRecord) => Record<string, unknown>,
  recordOf: (record: RawRecord) => RawRecord
): Promise<Verification> {
  const records = await listOf(session, active, kind);
  const record = requireRecord(records, idField[kind], kind, id);
  const current = storedFields(record);
  return {
    after: recordOf(record),
    differing: Object.keys(request)
      .filter((key) => !sameField(request[key], current[key]))
      .map((key) => displayName[key] ?? key)
  };
}

const text = (v: unknown): string | undefined => (v == null ? undefined : String(v));

const areaRecord = (a: RawRecord): RawRecord =>
  compact({
    id: a['area_id'] as string,
    name: a['name'] as string,
    floorId: text(a['floor_id']),
    icon: text(a['icon']),
    aliases: a['aliases'] ?? [],
    labels: a['labels'] ?? []
  }) as RawRecord;

const floorRecord = (f: RawRecord): RawRecord =>
  compact({
    id: f['floor_id'] as string,
    name: f['name'] as string,
    level: (f['level'] as number | null) ?? undefined,
    icon: text(f['icon']),
    aliases: f['aliases'] ?? []
  }) as RawRecord;

const labelRecord = (l: RawRecord): RawRecord =>
  compact({
    id: l['label_id'] as string,
    name: l['name'] as string,
    color: text(l['color']),
    icon: text(l['icon']),
    description: text(l['description'])
  }) as RawRecord;

const entityRecord = (e: RawRecord): RawRecord =>
  compact({
    id: e['entity_id'] as string,
    name: text(e['name']),
    icon: text(e['icon']),
    areaId: text(e['area_id']),
    labels: e['labels'] ?? [],
    aliases: (Array.isArray(e['aliases']) ? e['aliases'] : []).filter((a) => a !== null),
    hidden: e['hidden_by'] != null || undefined,
    disabled: e['disabled_by'] != null || undefined
  }) as RawRecord;

const deviceRecord = (d: RawRecord): RawRecord =>
  compact({
    id: d['id'] as string,
    name: text(d['name_by_user']),
    areaId: text(d['area_id']),
    labels: d['labels'] ?? [],
    disabled: d['disabled_by'] != null || undefined
  }) as RawRecord;

type FieldSpec =
  | {
      readonly t: 'value';
      readonly key: string;
      readonly flag: string;
      readonly clear?: string | undefined;
    }
  | { readonly t: 'list'; readonly key: string; readonly flag: string; readonly clear: string }
  | { readonly t: 'toggle'; readonly key: string; readonly on: string; readonly off: string };

const value = (key: string, flag: string, clear?: string): FieldSpec => ({
  t: 'value',
  key,
  flag,
  clear
});
const list = (key: string, flag: string, clear: string): FieldSpec => ({
  t: 'list',
  key,
  flag,
  clear
});
const toggle = (key: string, on: string, off: string): FieldSpec => ({ t: 'toggle', key, on, off });

// Field order is also the order flag conflicts and differing fields are reported in.
const fields: Record<Kind, readonly FieldSpec[]> = {
  area: [
    value('name', 'name'),
    value('floor_id', 'floor', 'clearFloor'),
    value('icon', 'icon', 'clearIcon'),
    list('aliases', 'alias', 'clearAliases'),
    list('labels', 'label', 'clearLabels')
  ],
  floor: [
    value('name', 'name'),
    value('level', 'level', 'clearLevel'),
    value('icon', 'icon', 'clearIcon'),
    list('aliases', 'alias', 'clearAliases')
  ],
  label: [
    value('name', 'name'),
    value('color', 'color', 'clearColor'),
    value('icon', 'icon', 'clearIcon'),
    value('description', 'description', 'clearDescription')
  ],
  entity: [
    value('name', 'name', 'clearName'),
    value('icon', 'icon', 'clearIcon'),
    value('area_id', 'area', 'clearArea'),
    list('labels', 'label', 'clearLabels'),
    list('aliases', 'alias', 'clearAliases'),
    toggle('hidden_by', 'hide', 'unhide'),
    toggle('disabled_by', 'disable', 'enable')
  ],
  device: [
    value('name_by_user', 'name', 'clearName'),
    value('area_id', 'area', 'clearArea'),
    list('labels', 'label', 'clearLabels'),
    toggle('disabled_by', 'disable', 'enable')
  ]
};

/** Builds the update/create request from the field table. */
function requestOf(spec: readonly FieldSpec[], flags: object): Record<string, unknown> {
  const f = flags as Record<string, unknown>;
  const request: Record<string, unknown> = {};
  for (const field of spec) {
    if (field.t === 'value') {
      const cleared = field.clear !== undefined && f[field.clear] === true;
      if (f[field.flag] !== undefined || cleared) {
        request[field.key] = cleared ? null : f[field.flag];
      }
    } else if (field.t === 'list') {
      const cleared = f[field.clear] === true;
      if (given(f[field.flag]) || cleared) {
        request[field.key] = cleared ? [] : (f[field.flag] ?? []);
      }
    } else if (f[field.on] === true || f[field.off] === true) {
      request[field.key] = f[field.on] === true ? 'user' : null;
    }
  }
  return request;
}

/** Update preconditions: no flag combined with its counterpart, and at least one field flag given. */
function checkUpdateFlags(
  kind: Kind,
  flags: object,
  extra: readonly [string, string][] = []
): void {
  const f = flags as Record<string, unknown>;
  const pairs: [string, string][] = [...extra];
  const keys: string[] = extra.flat();
  for (const field of fields[kind]) {
    if (field.t === 'toggle') {
      pairs.push([field.on, field.off]);
      keys.push(field.on, field.off);
    } else {
      keys.push(field.flag);
      if (field.clear !== undefined) {
        pairs.push([field.flag, field.clear]);
        keys.push(field.clear);
      }
    }
  }
  refuseBoth(f, ...pairs);
  if (keys.every((key) => !given(f[key]))) {
    throw new UsageError('at least one field flag is required');
  }
}

/** The registry refs a request makes: the floor or area assignment, plus its labels. */
function refsOf(request: Record<string, unknown>): { kind: Kind; id: string }[] {
  return [
    ...(typeof request['floor_id'] === 'string'
      ? [{ kind: 'floor' as const, id: request['floor_id'] }]
      : []),
    ...(typeof request['area_id'] === 'string'
      ? [{ kind: 'area' as const, id: request['area_id'] }]
      : []),
    ...((request['labels'] as string[] | undefined) ?? []).map((id) => ({
      kind: 'label' as const,
      id
    }))
  ];
}

/** The stored values for the request keys. */
function currentOf(record: RawRecord, request: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.keys(request).map((key) => [key, record[key] ?? null]));
}

interface ListFlags extends GuardFlags {
  readonly name?: string;
  readonly icon?: string;
  readonly clearIcon?: boolean;
  readonly alias?: readonly string[];
  readonly clearAliases?: boolean;
}

interface AreaFlags extends ListFlags {
  readonly floor?: string;
  readonly clearFloor?: boolean;
  readonly label?: readonly string[];
  readonly clearLabels?: boolean;
}

interface FloorFlags extends ListFlags {
  readonly level?: number;
  readonly clearLevel?: boolean;
}

// Labels have no aliases or sub-labels in the HA registry.
interface LabelFlags extends GuardFlags {
  readonly name?: string;
  readonly icon?: string;
  readonly clearIcon?: boolean;
  readonly color?: string;
  readonly clearColor?: boolean;
  readonly description?: string;
  readonly clearDescription?: boolean;
}

// --name is required on create, optional on update; create has no clear flags.
type AreaCreateFlags = Omit<
  AreaFlags,
  'name' | 'clearFloor' | 'clearIcon' | 'clearAliases' | 'clearLabels'
> & { readonly name: string };
type FloorCreateFlags = Omit<FloorFlags, 'name' | 'clearLevel' | 'clearIcon' | 'clearAliases'> & {
  readonly name: string;
};
type LabelCreateFlags = Omit<
  LabelFlags,
  'name' | 'clearColor' | 'clearIcon' | 'clearDescription'
> & { readonly name: string };

type SimpleKind = 'area' | 'floor' | 'label';

const simpleRecord: Record<SimpleKind, (r: RawRecord) => RawRecord> = {
  area: areaRecord,
  floor: floorRecord,
  label: labelRecord
};

/** Which registries a delete reads, and the records of theirs that lose the deleted record. */
const dependents: Record<
  SimpleKind,
  { readonly kinds: readonly Kind[]; readonly matches: (record: RawRecord, id: string) => boolean }
> = {
  area: { kinds: ['device', 'entity'], matches: (r, id) => r['area_id'] === id },
  floor: { kinds: ['area'], matches: (r, id) => r['floor_id'] === id },
  label: {
    kinds: ['area', 'device', 'entity'],
    matches: (r, id) => Array.isArray(r['labels']) && (r['labels'] as unknown[]).includes(id)
  }
};

async function planSimple(
  session: HaSession,
  active: ActiveContext,
  kind: SimpleKind,
  operation: Operation,
  flags: object,
  id: string | null
): Promise<Plan> {
  const request = requestOf(fields[kind], flags);
  const needed = new Set<Kind>([kind, ...refsOf(request).map((ref) => ref.kind)]);
  if (operation === 'delete') {
    for (const k of dependents[kind].kinds) {
      needed.add(k);
    }
  }
  const registries = new Map(
    await Promise.all([...needed].map(async (k) => [k, await listOf(session, active, k)] as const))
  );
  const records = registries.get(kind) ?? [];

  if (operation === 'create') {
    const name = request['name'] as string;
    checkRefs(refsOf(request), registries);
    const clash = records.find(
      (r) => typeof r['name'] === 'string' && r['name'].toLowerCase() === name.toLowerCase()
    );
    const after = simpleRecord[kind]({ ...request, [idField[kind]]: null });
    const problem =
      clash === undefined
        ? undefined
        : `the name "${name}" is already used by ${kind} "${String(clash[idField[kind]])}"`;
    return plan({
      operation,
      kind,
      id: null,
      before: null,
      after,
      problem,
      changed: true,
      hash:
        problem === undefined
          ? hashOf(active, kind, operation, null, request, null, [])
          : undefined,
      write:
        problem === undefined
          ? { command: `config/${kind}_registry/create`, params: request }
          : undefined,
      verify: async (writeResult) => {
        const created = writeResult as RawRecord;
        return verifyListRecord(
          session,
          active,
          kind,
          String(created[idField[kind]]),
          request,
          (r) => currentOf(r, request),
          simpleRecord[kind]
        );
      }
    });
  }

  const target = requireRecord(records, idField[kind], kind, id as string);
  const targetModifiedAt = modifiedAt(target);

  if (operation === 'delete') {
    const { affected, triples } = affectedOf(dependents[kind].kinds, (k) =>
      (registries.get(k) ?? []).filter((r) => dependents[kind].matches(r, id as string))
    );
    return plan({
      operation,
      kind,
      id,
      before: simpleRecord[kind](target),
      after: null,
      affected,
      changed: true,
      hash: hashOf(active, kind, operation, id, {}, targetModifiedAt, triples),
      write: { command: `config/${kind}_registry/delete`, params: { [`${kind}_id`]: id } },
      verify: async () => {
        const remaining = await listOf(session, active, kind);
        return {
          after: null,
          differing: [],
          stillPresent: remaining.some((r) => r[idField[kind]] === id)
        };
      }
    });
  }

  checkRefs(refsOf(request), registries);
  const differing = diffFields(request, currentOf(target, request));
  const write = Object.fromEntries(differing.map((key) => [key, request[key]]));
  return plan({
    operation,
    kind,
    id,
    before: simpleRecord[kind](target),
    after: simpleRecord[kind]({ ...target, ...request }),
    changed: differing.length > 0,
    hash: hashOf(active, kind, operation, id, request, targetModifiedAt, []),
    write:
      differing.length === 0
        ? undefined
        : {
            command: `config/${kind}_registry/update`,
            params: { [`${kind}_id`]: id, ...write }
          },
    verify: async () =>
      verifyListRecord(
        session,
        active,
        kind,
        id as string,
        request,
        (r) => currentOf(r, request),
        simpleRecord[kind]
      )
  });
}

interface EntityFlags extends GuardFlags {
  readonly name?: string;
  readonly clearName?: boolean;
  readonly icon?: string;
  readonly clearIcon?: boolean;
  readonly area?: string;
  readonly clearArea?: boolean;
  readonly label?: readonly string[];
  readonly clearLabels?: boolean;
  readonly alias?: readonly string[];
  readonly clearAliases?: boolean;
  readonly hide?: boolean;
  readonly unhide?: boolean;
  readonly disable?: boolean;
  readonly enable?: boolean;
  readonly newId?: string;
  readonly automaticId?: boolean;
}

interface DeviceFlags extends GuardFlags {
  readonly name?: string;
  readonly clearName?: boolean;
  readonly area?: string;
  readonly clearArea?: boolean;
  readonly label?: readonly string[];
  readonly clearLabels?: boolean;
  readonly disable?: boolean;
  readonly enable?: boolean;
}

const entityExtended = type({
  entity_id: 'string',
  id: 'string',
  'name?': 'string | null',
  'icon?': 'string | null',
  'area_id?': 'string | null',
  'labels?': 'string[]',
  'aliases?': '(string | null)[]',
  'hidden_by?': 'string | null',
  'disabled_by?': 'string | null',
  'config_entry_id?': 'string | null',
  'modified_at?': 'number'
});

async function getEntity(
  session: HaSession,
  active: ActiveContext,
  id: string
): Promise<RawRecord> {
  const command = 'config/entity_registry/get';
  try {
    return parseResult(
      entityExtended,
      await session.send(command, { entity_id: id }),
      command,
      active.token
    ) as RawRecord;
  } catch (error) {
    if (error instanceof HaCommandError && error.haCode === 'not_found') {
      throw new NotFoundError(
        `entity "${id}" has no registry entry`,
        'Only entities with a unique ID are in the registry. Check the ID with `hactl get entities`.'
      );
    }
    throw error;
  }
}

/** The entity's stored values for the request keys, including its current entity_id. */
const entityStored = (record: RawRecord): Record<string, unknown> => ({
  name: record['name'] ?? null,
  icon: record['icon'] ?? null,
  area_id: record['area_id'] ?? null,
  labels: record['labels'] ?? [],
  aliases: record['aliases'] ?? [],
  hidden_by: record['hidden_by'] ?? null,
  disabled_by: record['disabled_by'] ?? null,
  new_entity_id: record['entity_id']
});

async function planEntityUpdate(
  session: HaSession,
  active: ActiveContext,
  flags: EntityFlags,
  id: string
): Promise<Plan> {
  const request = requestOf(fields.entity, flags);
  const wantsRename = flags.newId !== undefined || flags.automaticId === true;

  const [target, entities, areas, labels, stateList] = await Promise.all([
    getEntity(session, active, id),
    listOf(session, active, 'entity'),
    'area_id' in request && request['area_id'] !== null
      ? listOf(session, active, 'area')
      : Promise.resolve(undefined),
    given(flags.label) ? listOf(session, active, 'label') : Promise.resolve(undefined),
    wantsRename ? readHa(session, active.token, 'states') : Promise.resolve(undefined)
  ]);

  checkRefs(
    refsOf(request),
    new Map<Kind, readonly RawRecord[] | undefined>([
      ['area', areas],
      ['label', labels]
    ])
  );

  // Resolve the requested rename to a concrete ID.
  const unavailable: string[] = [];
  let entityId: Plan['entityId'];
  let newEntityId: string | undefined;
  if (flags.newId !== undefined) {
    newEntityId = flags.newId;
    entityId = { new: newEntityId };
  } else if (flags.automaticId === true) {
    const command = 'config/entity_registry/get_automatic_entity_ids';
    const overrides: Record<string, unknown> = {};
    if ('name' in request) {
      overrides['name'] = request['name'];
    }
    if ('area_id' in request) {
      overrides['area_id'] = request['area_id'];
    }
    try {
      const result = parseResult(
        type({ '[string]': 'string | null' }),
        await session.send(command, {
          entity_ids: [id],
          ...(Object.keys(overrides).length > 0 ? { overrides: { [id]: overrides } } : {})
        }),
        command,
        active.token
      );
      const proposed = result[id];
      if (proposed === null || proposed === undefined) {
        unavailable.push('automaticId');
        entityId = undefined;
      } else {
        newEntityId = proposed;
        entityId = { new: proposed };
      }
    } catch (error) {
      if (error instanceof HaCommandError && error.haCode === 'unknown_command') {
        unavailable.push('automaticId');
        entityId = undefined;
      } else {
        throw error;
      }
    }
  }
  if (newEntityId !== undefined && entityId !== undefined && newEntityId !== id) {
    const domain = newEntityId.split('.')[0];
    if (domain !== id.split('.')[0]) {
      entityId = { ...entityId, problem: `has a different domain than "${id}"` };
    } else if (entities.some((e) => e['entity_id'] === newEntityId && e['id'] !== target['id'])) {
      entityId = { ...entityId, problem: 'is already registered to another entity' };
    } else if ((stateList ?? []).some((s) => s['entity_id'] === newEntityId)) {
      entityId = { ...entityId, problem: 'is already used by a live state' };
    }
  }
  if (newEntityId !== undefined) {
    request['new_entity_id'] = newEntityId;
  }

  const current = entityStored(target);
  const differing = diffFields(
    Object.fromEntries(Object.entries(request).filter(([key]) => key in current)),
    current
  );
  const write = Object.fromEntries(differing.map((key) => [key, request[key]]));
  const problem = entityId?.problem;
  const after = entityRecord({
    ...target,
    ...request,
    entity_id: newEntityId ?? target['entity_id']
  });
  return plan({
    operation: 'update',
    kind: 'entity',
    id,
    before: entityRecord(target),
    after,
    entityId,
    problem,
    unavailable,
    changed: differing.length > 0,
    hash:
      problem === undefined && unavailable.length === 0
        ? hashOf(active, 'entity', 'update', id, request, modifiedAt(target), [])
        : undefined,
    write:
      problem === undefined && differing.length > 0
        ? { command: 'config/entity_registry/update', params: { entity_id: id, ...write } }
        : undefined,
    verify: async () => {
      const records = await listOf(session, active, 'entity');
      const renamed = records.find((r) => r['id'] === target['id']);
      if (renamed === undefined) {
        throw new HaError(`cannot verify the update of "${id}": the entity no longer exists`);
      }
      const stored = await getEntity(session, active, String(renamed['entity_id']));
      const storedCurrent = entityStored(stored);
      return {
        after: entityRecord(stored),
        differing: diffFields(
          Object.fromEntries(Object.entries(request).filter(([key]) => key in storedCurrent)),
          storedCurrent
        ).map((key) => displayName[key] ?? key)
      };
    }
  });
}

/** An entity is orphaned when its state is restored, or it has no state and no loaded config entry provides it. */
async function planEntityDelete(
  session: HaSession,
  active: ActiveContext,
  id: string
): Promise<Plan> {
  const target = await getEntity(session, active, id);
  const states = await readHa(session, active.token, 'states');
  const live = states.find((s) => s['entity_id'] === id);
  let orphan = live !== undefined && live['attributes']['restored'] === true;
  let uncertain = false;
  if (live === undefined) {
    const configEntryId = target['config_entry_id'];
    if (typeof configEntryId === 'string' && configEntryId !== '') {
      const entries = await readHa(session, active.token, 'configEntries');
      const providing = entries.find((e) => e.entry_id === configEntryId);
      orphan = providing === undefined || providing.state !== 'loaded';
    } else if (target['disabled_by'] == null) {
      orphan = true;
    } else {
      // A disabled YAML-platform entity has no state and no config entry to judge by.
      uncertain = true;
    }
  }
  // The whole plan is rebuilt right before the write, so this also refuses an entity that came back since the preview.
  if (uncertain) {
    throw new ConflictError(
      `entity "${id}" is disabled and hactl cannot tell whether it is still provided`,
      'Enable it first; if it is gone, Home Assistant will give it a restored state.'
    );
  }
  if (!orphan) {
    throw new ConflictError(
      `entity "${id}" is still provided: Home Assistant could register it again, and removing the entry would only reset its settings`
    );
  }
  const related = renameKinds(await relatedOf(session, active.token, 'entity', id));
  const affected = Object.fromEntries(Object.entries(related).filter(([, ids]) => ids.length > 0));
  const triples: Triple[] = Object.entries(affected).flatMap(([kind, ids]) =>
    ids.map((relatedId) => [kind, relatedId, null] as const)
  );
  return plan({
    operation: 'delete',
    kind: 'entity',
    id,
    before: entityRecord(target),
    after: null,
    affected,
    changed: true,
    hash: hashOf(active, 'entity', 'delete', id, {}, modifiedAt(target), triples),
    write: { command: 'config/entity_registry/remove', params: { entity_id: id } },
    verify: async () => {
      try {
        await getEntity(session, active, id);
        return { after: null, differing: [], stillPresent: true };
      } catch (error) {
        if (error instanceof NotFoundError) {
          return { after: null, differing: [] };
        }
        throw error;
      }
    }
  });
}

async function planDeviceUpdate(
  session: HaSession,
  active: ActiveContext,
  flags: DeviceFlags,
  id: string
): Promise<Plan> {
  const request = requestOf(fields.device, flags);
  const [devices, areas, labels] = await Promise.all([
    listOf(session, active, 'device'),
    'area_id' in request && request['area_id'] !== null
      ? listOf(session, active, 'area')
      : Promise.resolve(undefined),
    given(flags.label) ? listOf(session, active, 'label') : Promise.resolve(undefined)
  ]);
  checkRefs(
    refsOf(request),
    new Map<Kind, readonly RawRecord[] | undefined>([
      ['area', areas],
      ['label', labels]
    ])
  );
  const target = requireRecord(devices, 'id', 'device', id);
  const differing = diffFields(request, currentOf(target, request));
  const write = Object.fromEntries(differing.map((key) => [key, request[key]]));
  return plan({
    operation: 'update',
    kind: 'device',
    id,
    before: deviceRecord(target),
    after: deviceRecord({ ...target, ...request }),
    changed: differing.length > 0,
    hash: hashOf(active, 'device', 'update', id, request, modifiedAt(target), []),
    write:
      differing.length === 0
        ? undefined
        : { command: 'config/device_registry/update', params: { device_id: id, ...write } },
    verify: async () =>
      verifyListRecord(
        session,
        active,
        'device',
        id,
        request,
        (r) => currentOf(r, request),
        deviceRecord
      )
  });
}

async function runPlan(
  ctx: HactlContext,
  flags: GuardFlags,
  build: (session: HaSession, active: ActiveContext) => Promise<Plan>,
  previewHint: string
): Promise<void> {
  const active = await resolveActiveContext(ctx);
  await withHa(
    ctx,
    async ({ session }) => {
      const planned = await build(session, active);
      if (flags.dryRun === true) {
        printJson(
          ctx,
          redactData(
            compact({
              operation: planned.operation,
              kind: planned.kind,
              id: planned.id,
              before: planned.before,
              after: planned.after,
              affected: planned.operation === 'delete' ? planned.affected : undefined,
              entityId:
                planned.entityId === undefined
                  ? undefined
                  : { ...planned.entityId, referencesNotUpdated: true },
              problem: planned.problem,
              changed: planned.changed,
              hash: planned.hash,
              unavailable: planned.unavailable.length === 0 ? undefined : planned.unavailable
            }),
            active.token
          )
        );
        return;
      }
      if (planned.problem !== undefined) {
        throw new ConflictError(planned.problem);
      }
      if (planned.hash === undefined) {
        throw new HaError(
          `${planned.unavailable.join(' and ')} could not be read, so the ${planned.operation} of "${planned.id ?? planned.kind}" cannot be checked`
        );
      }
      if (planned.hash !== (flags.ifHash as string)) {
        throw new ConflictError(
          `the registry changed since the --if-hash hash was made`,
          `Preview it again with \`${previewHint}\`.`
        );
      }
      const result =
        planned.write === undefined
          ? undefined
          : await sendRegistry(session, active, planned.write.command, planned.write.params);
      const check = await planned.verify(result);
      if (check.stillPresent === true) {
        throw new HaError(
          `Home Assistant accepted the delete of "${planned.id}", but the record still exists`
        );
      }
      if (check.differing.length > 0) {
        throw new HaError(
          `the ${planned.operation} of "${planned.id ?? 'the record'}" did not persist: ${check.differing.join(', ')} read back differently`
        );
      }
      const writeResult = result as Record<string, unknown> | undefined;
      printJson(
        ctx,
        redactData(
          compact({
            operation: planned.operation,
            kind: planned.kind,
            id:
              planned.operation === 'create' && writeResult !== undefined
                ? ((writeResult[`${planned.kind}_id`] ?? writeResult['entity_id'] ?? planned.id) as
                    | string
                    | null)
                : planned.id,
            before: planned.before,
            after: planned.operation === 'delete' ? null : (check.after ?? planned.after),
            affected: planned.affected,
            requireRestart:
              typeof writeResult?.['require_restart'] === 'boolean'
                ? (writeResult['require_restart'] as boolean)
                : undefined,
            reloadDelay:
              typeof writeResult?.['reload_delay'] === 'number'
                ? (writeResult['reload_delay'] as number)
                : undefined,
            verified: true
          }),
          active.token
        )
      );
    },
    active
  );
}

const requiredNameFlag = {
  kind: 'parsed',
  parse: String,
  brief: 'Name',
  placeholder: 'name'
} as const;
const optionalNameFlag = { ...requiredNameFlag, optional: true } as const;

const iconFlag = {
  icon: {
    kind: 'parsed',
    parse: String,
    optional: true,
    brief: 'Icon, e.g. mdi:home',
    placeholder: 'icon'
  },
  clearIcon: { kind: 'boolean', optional: true, brief: 'Remove the icon' }
} as const;

const aliasFlags = {
  alias: {
    kind: 'parsed',
    parse: String,
    optional: true,
    variadic: true,
    brief: 'Alias (repeatable, replaces the whole list)',
    placeholder: 'alias'
  },
  clearAliases: { kind: 'boolean', optional: true, brief: 'Remove all aliases' }
} as const;

const labelFlags = {
  label: {
    kind: 'parsed',
    parse: String,
    optional: true,
    variadic: true,
    brief: 'Label ID (repeatable, replaces the whole list)',
    placeholder: 'label-id'
  },
  clearLabels: { kind: 'boolean', optional: true, brief: 'Remove all labels' }
} as const;

const areaFlags = {
  area: { kind: 'parsed', parse: String, optional: true, brief: 'Area ID', placeholder: 'area-id' },
  clearArea: { kind: 'boolean', optional: true, brief: 'Remove the area assignment' }
} as const;

const toggleFlags = {
  disable: { kind: 'boolean', optional: true, brief: 'Disable it' },
  enable: { kind: 'boolean', optional: true, brief: 'Enable it' }
} as const;

const createAliasFlag = {
  ...aliasFlags.alias,
  brief: 'Alias. Repeat for more'
} as const;

const createLabelFlag = {
  ...labelFlags.label,
  brief: 'Label ID. Repeat for more'
} as const;

const floorFlag = {
  kind: 'parsed',
  parse: String,
  optional: true,
  brief: 'Floor ID',
  placeholder: 'floor-id'
} as const;

const levelFlag = {
  kind: 'parsed',
  parse: (input: string): number => {
    if (!/^-?\d+$/.test(input)) {
      throw new UsageError(`--level must be a whole number, not "${input}"`);
    }
    return Number(input);
  },
  optional: true,
  brief: 'Level, a whole number',
  placeholder: 'level'
} as const;

const labelThemeColors = new Set([
  'primary',
  'accent',
  'disabled',
  'red',
  'pink',
  'purple',
  'deep-purple',
  'indigo',
  'blue',
  'light-blue',
  'cyan',
  'teal',
  'green',
  'light-green',
  'lime',
  'yellow',
  'amber',
  'orange',
  'deep-orange',
  'brown',
  'light-grey',
  'grey',
  'dark-grey',
  'blue-grey',
  'black',
  'white'
]);

const parseColor = (input: string): string => {
  if (!/^#[0-9a-f]{6}$/i.test(input) && !labelThemeColors.has(input)) {
    throw new UsageError(
      `--color must be a #RRGGBB hex color or a theme color name, not "${input}"`
    );
  }
  return input;
};

const colorFlag = {
  kind: 'parsed',
  parse: parseColor,
  optional: true,
  brief: '#RRGGBB or a theme color name',
  placeholder: 'color'
} as const;

const descriptionFlag = {
  kind: 'parsed',
  parse: String,
  optional: true,
  brief: 'Description',
  placeholder: 'text'
} as const;

const idPositional = (placeholder: string, brief: string) =>
  ({
    kind: 'tuple',
    parameters: [{ brief, placeholder, parse: String }]
  }) as const;

const redactionHelp = `Recognizable secrets print as REDACTED. Others may not.`;

const createApprovalHelp = `Exactly one of --dry-run or --if-hash <sha256> is required. --dry-run only reads
and prints { "operation", "kind", "id", "before", "after", "problem", "changed",
"hash" } (absent fields omitted). --if-hash needs an admin token, rechecks the
hash immediately before writing, fails with conflict on mismatch or a name
clash, and prints { "operation", "kind", "id", "before", "after", "affected",
"verified": true } after reading the created record back.

${redactionHelp}`;

const updateApprovalHelp = `At least one field flag is required. Combining a flag with its --clear-*
counterpart or opposing toggle fails usage_error. An unknown ID fails
not_found. Exactly one of --dry-run or --if-hash <sha256> is required.
--dry-run only reads and prints { "operation", "kind", "id", "before", "after",
"changed", "hash" } (absent fields omitted). --if-hash needs an admin token,
rechecks the hash covering the request and modification time immediately before
writing, fails conflict on mismatch, writes nothing when stored values already
match, and prints { "operation", "kind", "id", "before", "after", "affected",
"verified": true } after reading back. The output is the only record of the
previous state.

${redactionHelp}`;

const deleteApprovalHelp = `An unknown ID fails not_found. Exactly one of --dry-run or --if-hash <sha256>
is required. --dry-run only reads and prints { "operation", "kind", "id",
"before", "after", "affected", "changed", "hash" } (absent fields omitted).
--if-hash needs an admin token, rechecks the hash covering the target and
affected records immediately before deleting, fails conflict on mismatch, and
prints { "operation", "kind", "id", "before", "after", "affected",
"verified": true } after confirming the record is gone. The output is the only
record of the previous state. A deleted record cannot be recreated with the
same ID.

${redactionHelp}`;

function deleteCommand(kind: SimpleKind, impact: string, example: string) {
  const target = `${kind === 'area' ? 'an' : 'a'} ${kind}`;
  const brief = `Delete ${target} after preview`;
  const placeholder = `${kind}-id`;
  return buildCommand<GuardFlags, [string], HactlContext>({
    docs: {
      brief,
      fullDescription: `${brief}

Deletes ${kind} <${placeholder}>. The preview lists ${impact}.

${deleteApprovalHelp}

  hactl registry ${kind} delete ${example} --dry-run`
    },
    parameters: {
      flags: { ...guardFlags },
      positional: idPositional(
        placeholder,
        `${kind.charAt(0).toUpperCase()}${kind.slice(1)} ID to delete`
      )
    },
    async func(flags, id) {
      requireDryRunOrHash(flags);
      await runPlan(
        this,
        flags,
        (session, active) => planSimple(session, active, kind, 'delete', {}, id),
        `hactl registry ${kind} delete ${id} --dry-run`
      );
    }
  });
}

function createCommand<F extends GuardFlags>(
  kind: SimpleKind,
  fullDescription: string,
  fieldFlags: FlagParametersForType<Omit<F, keyof GuardFlags>, HactlContext>
) {
  return buildCommand<F, [], HactlContext>({
    docs: {
      brief: `Create ${kind === 'area' ? 'an' : 'a'} ${kind} after preview`,
      fullDescription
    },
    parameters: {
      flags: { ...guardFlags, ...fieldFlags } as FlagParametersForType<F, HactlContext>,
      positional: { kind: 'tuple', parameters: [] }
    },
    async func(flags) {
      requireDryRunOrHash(flags);
      await runPlan(
        this,
        flags,
        (session, active) => planSimple(session, active, kind, 'create', flags, null),
        `hactl registry ${kind} create --dry-run`
      );
    }
  });
}

function updateCommand<F extends GuardFlags>(
  kind: SimpleKind,
  fullDescription: string,
  fieldFlags: FlagParametersForType<Omit<F, keyof GuardFlags>, HactlContext>
) {
  return buildCommand<F, [string], HactlContext>({
    docs: {
      brief: `Update ${kind === 'area' ? 'an' : 'a'} ${kind} after preview`,
      fullDescription
    },
    parameters: {
      flags: { ...guardFlags, ...fieldFlags } as FlagParametersForType<F, HactlContext>,
      positional: idPositional(
        `${kind}-id`,
        `${kind.charAt(0).toUpperCase()}${kind.slice(1)} ID to update`
      )
    },
    async func(flags, id) {
      requireDryRunOrHash(flags);
      checkUpdateFlags(kind, flags);
      await runPlan(
        this,
        flags,
        (session, active) => planSimple(session, active, kind, 'update', flags, id),
        `hactl registry ${kind} update ${id} --dry-run`
      );
    }
  });
}

const areaCreateCommand = createCommand<AreaCreateFlags>(
  'area',
  `Create an area after preview

Creates an area. --name is required. The floor and labels must exist (otherwise
not_found). A name already in use is reported in the preview with no approval
hash.

${createApprovalHelp}

  hactl registry area create --name Kitchen --floor upstairs --dry-run`,
  {
    name: requiredNameFlag,
    floor: floorFlag,
    icon: iconFlag.icon,
    alias: createAliasFlag,
    label: createLabelFlag
  }
);

const areaUpdateCommand = updateCommand<AreaFlags>(
  'area',
  `Update an area after preview

Updates area <area-id>, changing only the given fields. Repeated --alias and
--label replace the whole list. The floor and labels must exist.

${updateApprovalHelp}

  hactl registry area update kitchen --floor upstairs --dry-run`,
  {
    name: optionalNameFlag,
    floor: floorFlag,
    clearFloor: { kind: 'boolean', optional: true, brief: 'Remove the floor assignment' },
    ...iconFlag,
    ...aliasFlags,
    ...labelFlags
  }
);

const floorCreateCommand = createCommand<FloorCreateFlags>(
  'floor',
  `Create a floor after preview

Creates a floor. --name is required. A name already in use is reported in the
preview with no approval hash.

${createApprovalHelp}

  hactl registry floor create --name "Top floor" --level 2 --dry-run`,
  {
    name: requiredNameFlag,
    level: levelFlag,
    icon: iconFlag.icon,
    alias: createAliasFlag
  }
);

const floorUpdateCommand = updateCommand<FloorFlags>(
  'floor',
  `Update a floor after preview

Updates floor <floor-id>, changing only the given fields. Repeated --alias
replaces the whole list.

${updateApprovalHelp}

  hactl registry floor update upstairs --level 2 --dry-run`,
  {
    name: optionalNameFlag,
    level: levelFlag,
    clearLevel: { kind: 'boolean', optional: true, brief: 'Remove the level' },
    ...iconFlag,
    ...aliasFlags
  }
);

const labelCreateCommand = createCommand<LabelCreateFlags>(
  'label',
  `Create a label after preview

Creates a label. --name is required. A name already in use is reported in the
preview with no approval hash.

${createApprovalHelp}

  hactl registry label create --name outdoor --color green --dry-run`,
  {
    name: requiredNameFlag,
    color: colorFlag,
    icon: iconFlag.icon,
    description: descriptionFlag
  }
);

const labelUpdateCommand = updateCommand<LabelFlags>(
  'label',
  `Update a label after preview

Updates label <label-id>, changing only the given fields.

${updateApprovalHelp}

  hactl registry label update night --color '#336699' --dry-run`,
  {
    name: optionalNameFlag,
    color: colorFlag,
    clearColor: { kind: 'boolean', optional: true, brief: 'Remove the color' },
    ...iconFlag,
    description: descriptionFlag,
    clearDescription: { kind: 'boolean', optional: true, brief: 'Remove the description' }
  }
);

const entityUpdateCommand = buildCommand<EntityFlags, [string], HactlContext>({
  docs: {
    brief: 'Update entity metadata after preview',
    fullDescription: `Update entity metadata after preview

Updates entity <entity-id> metadata, changing only the given fields. A cleared
name falls back to Home Assistant's default. Repeated --label and --alias flags
replace the whole list. The area and labels must exist.

--new-id takes a full entity ID. --automatic-id asks Home Assistant to propose
one for the pending name and area. The preview adds "entityId" with the
resulting ID and reports a collision or a different domain in "problem" (with no
"hash"). Automations, scripts and dashboards still referring to the old ID are
not updated. If Home Assistant cannot propose an ID, "unavailable" lists
"automaticId", no "hash" is given, and --if-hash fails with ha_error. Enabling a
disabled entity may report "requireRestart" or "reloadDelay".

${updateApprovalHelp}

  hactl registry entity update light.kitchen --name 'Kitchen ceiling' --dry-run`
  },
  parameters: {
    flags: {
      ...guardFlags,
      name: optionalNameFlag,
      clearName: { kind: 'boolean', optional: true, brief: 'Fall back to the default name' },
      ...iconFlag,
      ...areaFlags,
      ...labelFlags,
      ...aliasFlags,
      hide: { kind: 'boolean', optional: true, brief: 'Hide it' },
      unhide: { kind: 'boolean', optional: true, brief: 'Unhide it' },
      ...toggleFlags,
      newId: {
        kind: 'parsed',
        parse: (input: string): string => {
          if (!entityIdPattern.test(input)) {
            throw new UsageError(
              `--new-id must be an entity ID such as light.name, not "${input}"`
            );
          }
          return input;
        },
        optional: true,
        brief: 'New entity ID',
        placeholder: 'entity-id'
      },
      automaticId: {
        kind: 'boolean',
        optional: true,
        brief: 'Let Home Assistant propose the entity ID for the pending name and area'
      }
    },
    positional: idPositional('entity-id', 'Entity ID to update')
  },
  async func(flags, id) {
    requireDryRunOrHash(flags);
    if (!entityIdPattern.test(id)) {
      throw new UsageError(`the target must be an entity ID such as light.name, not "${id}"`);
    }
    checkUpdateFlags('entity', flags, [['newId', 'automaticId']]);
    await runPlan(
      this,
      flags,
      (session, active) => planEntityUpdate(session, active, flags, id),
      `hactl registry entity update ${id} --dry-run`
    );
  }
});

const entityDeleteCommand = buildCommand<GuardFlags, [string], HactlContext>({
  docs: {
    brief: 'Delete an orphaned entity after preview',
    fullDescription: `Delete an orphaned entity after preview

Deletes the registry entry of entity <entity-id>. Only an orphaned entry can be
deleted: one whose state is restored, one with no state whose config entry is
absent or no longer loaded, or one with no state, no config entry and no
disable flag. A still-provided entity is refused with conflict, because Home
Assistant could register it again and removing the entry would only reset its
settings. A disabled entity has no state but may still be provided: one with a
loaded config entry is refused outright, and one without a config entry fails
because hactl cannot tell — enable it first so Home Assistant restores its
state if it is gone.

The preview lists under "affected" the items Home Assistant's related search
reports for the entity ID, such as automations or scripts still using it. They
are not changed, and dashboards are not checked.

${deleteApprovalHelp}

  hactl registry entity delete light.gone --dry-run`
  },
  parameters: {
    flags: { ...guardFlags },
    positional: idPositional('entity-id', 'Entity ID to delete')
  },
  async func(flags, id) {
    requireDryRunOrHash(flags);
    if (!entityIdPattern.test(id)) {
      throw new UsageError(`the target must be an entity ID such as light.name, not "${id}"`);
    }
    await runPlan(
      this,
      flags,
      (session, active) => planEntityDelete(session, active, id),
      `hactl registry entity delete ${id} --dry-run`
    );
  }
});

const deviceUpdateCommand = buildCommand<DeviceFlags, [string], HactlContext>({
  docs: {
    brief: 'Update device metadata after preview',
    fullDescription: `Update device metadata after preview

Updates device <device-id> metadata, changing only the given fields. A cleared
name falls back to the integration's name. Repeated --label flags replace the
whole list. The area and labels must exist. Home Assistant refuses composite
devices.

${updateApprovalHelp}

  hactl registry device update dev-1 --area kitchen --dry-run`
  },
  parameters: {
    flags: {
      ...guardFlags,
      name: optionalNameFlag,
      clearName: { kind: 'boolean', optional: true, brief: 'Fall back to the integration name' },
      ...areaFlags,
      ...labelFlags,
      ...toggleFlags
    },
    positional: idPositional('device-id', 'Device ID to update')
  },
  async func(flags, id) {
    requireDryRunOrHash(flags);
    checkUpdateFlags('device', flags);
    await runPlan(
      this,
      flags,
      (session, active) => planDeviceUpdate(session, active, flags, id),
      `hactl registry device update ${id} --dry-run`
    );
  }
});

export const registryRoutes = buildRouteMap<
  'area' | 'floor' | 'label' | 'entity' | 'device',
  HactlContext
>({
  routes: {
    area: buildRouteMap<'create' | 'update' | 'delete', HactlContext>({
      routes: {
        create: areaCreateCommand,
        update: areaUpdateCommand,
        delete: deleteCommand(
          'area',
          'the entities and devices whose area\nassignment is cleared',
          'kitchen'
        )
      },
      docs: {
        brief: 'Manage areas',
        fullDescription:
          'Manage areas\n\nCreate, update and delete areas after a previewed approval.'
      }
    }),
    floor: buildRouteMap<'create' | 'update' | 'delete', HactlContext>({
      routes: {
        create: floorCreateCommand,
        update: floorUpdateCommand,
        delete: deleteCommand('floor', 'the areas whose floor assignment is\ncleared', 'upstairs')
      },
      docs: {
        brief: 'Manage floors',
        fullDescription:
          'Manage floors\n\nCreate, update and delete floors after a previewed approval.'
      }
    }),
    label: buildRouteMap<'create' | 'update' | 'delete', HactlContext>({
      routes: {
        create: labelCreateCommand,
        update: labelUpdateCommand,
        delete: deleteCommand(
          'label',
          'the areas, devices and entities the\nlabel is removed from',
          'night'
        )
      },
      docs: {
        brief: 'Manage labels',
        fullDescription:
          'Manage labels\n\nCreate, update and delete labels after a previewed approval.'
      }
    }),
    entity: buildRouteMap<'update' | 'delete', HactlContext>({
      routes: { update: entityUpdateCommand, delete: entityDeleteCommand },
      docs: {
        brief: 'Manage entity metadata',
        fullDescription:
          'Manage entity metadata\n\nUpdate entity metadata and delete orphaned entries after a previewed approval.'
      }
    }),
    device: buildRouteMap<'update', HactlContext>({
      routes: { update: deviceUpdateCommand },
      docs: {
        brief: 'Manage device metadata',
        fullDescription:
          'Manage device metadata\n\nUpdate device metadata after a previewed approval.'
      }
    })
  },
  docs: {
    brief: 'Change registry metadata after a previewed approval',
    fullDescription: `Change registry metadata after a previewed approval

Creates, updates and deletes areas, floors and labels, deletes orphaned entity
entries, and updates entity and device metadata, the organization \`hactl get\`
and \`hactl search\` report.
Exact IDs come from \`hactl get\`. Every command requires --dry-run or --if-hash
<sha256>: the dry run prints the redacted before/after state, the records a
delete clears, and a hash the approval rechecks immediately before writing.
All writes need an admin token. See each command's --help.`
  }
});
