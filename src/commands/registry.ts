import { buildCommand, buildRouteMap } from '@stricli/core';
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
import type { Schema } from '../json-file.ts';
import { redactData } from '../redact.ts';
import {
  areaRegistry,
  compact,
  deviceRegistry,
  entityRegistry,
  floorRegistry,
  labelRegistry,
  states
} from '../resources.ts';
import { targetFingerprint } from '../snapshot.ts';
import { openHa, type HaSession } from '../ws.ts';
import { parseResult } from './get/read.ts';
import { adminHint } from './integration.ts';

const hashPattern = /^[a-f0-9]{64}$/i;
const entityIdPattern = /^[a-z0-9_]+\.[a-z0-9_]+$/;

interface GuardFlags {
  readonly dryRun?: boolean;
  readonly approve?: string;
}

const guardFlags = {
  dryRun: {
    kind: 'boolean',
    optional: true,
    brief: 'Print the preview without writing'
  },
  approve: {
    kind: 'parsed',
    parse: String,
    optional: true,
    brief: 'Approve the write with the hash a --dry-run printed',
    placeholder: 'hash'
  }
} as const;

const kebab = (name: string): string => name.replaceAll(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** stricli parses an absent variadic flag to [] — "given" means a real value or true. */
const given = (value: unknown): boolean =>
  Array.isArray(value) ? value.length > 0 : value !== undefined && value !== false;

function guard({ dryRun, approve }: GuardFlags): void {
  if ((dryRun === true) === (approve !== undefined)) {
    throw new UsageError('exactly one of --dry-run or --approve <hash> is required');
  }
  if (approve !== undefined && !hashPattern.test(approve)) {
    throw new UsageError('--approve must be a 64-digit hexadecimal SHA-256 hash');
  }
}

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

async function readList<T>(
  session: HaSession,
  token: ActiveContext['token'],
  command: string,
  schema: Schema<readonly T[]>
): Promise<readonly T[]> {
  return parseResult(schema, await session.send(command), command, token);
}

type Kind = 'area' | 'floor' | 'label' | 'entity' | 'device';
type Operation = 'create' | 'update' | 'delete';
type RawRecord = Record<string, unknown>;
type Triple = readonly [string, string, number | null];

const listCommand: Record<Kind, string> = {
  area: 'config/area_registry/list',
  floor: 'config/floor_registry/list',
  label: 'config/label_registry/list',
  entity: 'config/entity_registry/list',
  device: 'config/device_registry/list'
};

const listSchema: Record<Kind, Schema<readonly RawRecord[]>> = {
  area: areaRegistry as Schema<readonly RawRecord[]>,
  floor: floorRegistry as Schema<readonly RawRecord[]>,
  label: labelRegistry as Schema<readonly RawRecord[]>,
  entity: entityRegistry as Schema<readonly RawRecord[]>,
  device: deviceRegistry as Schema<readonly RawRecord[]>
};

const listOf = (session: HaSession, active: ActiveContext, kind: Kind) =>
  readList(session, active.token, listCommand[kind], listSchema[kind]);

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

const tri = (kind: Kind, record: RawRecord): Triple => [
  kind,
  String(record[idField[kind]]),
  typeof record['modified_at'] === 'number' ? (record['modified_at'] as number) : null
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
interface AreaCreateFlags extends GuardFlags {
  readonly name: string;
  readonly floor?: string;
  readonly icon?: string;
  readonly alias?: readonly string[];
  readonly label?: readonly string[];
}
interface FloorCreateFlags extends GuardFlags {
  readonly name: string;
  readonly level?: number;
  readonly icon?: string;
  readonly alias?: readonly string[];
}
interface LabelCreateFlags extends GuardFlags {
  readonly name: string;
  readonly color?: string;
  readonly icon?: string;
  readonly description?: string;
}

type SimpleKind = 'area' | 'floor' | 'label';

const simpleRecord: Record<SimpleKind, (r: RawRecord) => RawRecord> = {
  area: areaRecord,
  floor: floorRecord,
  label: labelRecord
};

/** Which flags each kind accepts and how they map to HA's update payload. */
function requestOf(
  kind: SimpleKind,
  flags: AreaFlags & FloorFlags & LabelFlags
): Record<string, unknown> {
  const request: Record<string, unknown> = {};
  if (flags.name !== undefined) {
    request['name'] = flags.name;
  }
  if (kind === 'area') {
    if (flags.floor !== undefined || flags.clearFloor === true) {
      request['floor_id'] = flags.clearFloor === true ? null : flags.floor;
    }
    if (given(flags.label) || flags.clearLabels === true) {
      request['labels'] = flags.clearLabels === true ? [] : (flags.label ?? []);
    }
  }
  if (kind === 'floor') {
    if (flags.level !== undefined || flags.clearLevel === true) {
      request['level'] = flags.clearLevel === true ? null : flags.level;
    }
  }
  if (kind === 'label') {
    if (flags.color !== undefined || flags.clearColor === true) {
      request['color'] = flags.clearColor === true ? null : flags.color;
    }
    if (flags.description !== undefined || flags.clearDescription === true) {
      request['description'] = flags.clearDescription === true ? null : flags.description;
    }
  }
  if (flags.icon !== undefined || flags.clearIcon === true) {
    request['icon'] = flags.clearIcon === true ? null : flags.icon;
  }
  if (given(flags.alias) || flags.clearAliases === true) {
    request['aliases'] = flags.clearAliases === true ? [] : (flags.alias ?? []);
  }
  return request;
}

/** The stored values for the request keys. */
function currentOf(record: RawRecord, request: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.keys(request).map((key) => [key, record[key] ?? null]));
}

async function planSimple(
  session: HaSession,
  active: ActiveContext,
  kind: SimpleKind,
  operation: Operation,
  flags: AreaFlags & FloorFlags & LabelFlags,
  id: string | null
): Promise<Plan> {
  const request = requestOf(kind, flags);
  const needed = new Set<Kind>([kind]);
  if (kind === 'area' && ('floor_id' in request || given(flags.label))) {
    if ('floor_id' in request && request['floor_id'] !== null) {
      needed.add('floor');
    }
    if (given(flags.label)) {
      needed.add('label');
    }
  }
  if (operation === 'delete') {
    for (const k of {
      area: ['entity', 'device'],
      floor: ['area'],
      label: ['area', 'device', 'entity']
    }[kind]) {
      needed.add(k as Kind);
    }
  }
  const registries = new Map(
    await Promise.all([...needed].map(async (k) => [k, await listOf(session, active, k)] as const))
  );
  const list = registries.get(kind) ?? [];

  if (operation === 'create') {
    const name = flags.name as string;
    checkRefs(
      [
        ...(typeof request['floor_id'] === 'string'
          ? [{ kind: 'floor' as const, id: request['floor_id'] }]
          : []),
        ...((request['labels'] as string[] | undefined) ?? []).map((l) => ({
          kind: 'label' as const,
          id: l
        }))
      ],
      registries
    );
    const clash = list.find(
      (r) => typeof r['name'] === 'string' && r['name'].toLowerCase() === name.toLowerCase()
    );
    const after = compact({
      id: null,
      name,
      ...(kind === 'area' ? { floorId: text(request['floor_id']) } : {}),
      ...(kind === 'floor' ? { level: (request['level'] as number | undefined) ?? undefined } : {}),
      ...(kind === 'label'
        ? { color: text(request['color']), description: text(request['description']) }
        : {}),
      icon: text(request['icon']),
      ...(kind !== 'label' ? { aliases: request['aliases'] ?? [] } : {}),
      ...(kind === 'area' ? { labels: request['labels'] ?? [] } : {})
    }) as RawRecord;
    const problem =
      clash === undefined
        ? undefined
        : `the name "${name}" is already used by ${kind} "${String(clash[idField[kind]])}"`;
    return {
      operation,
      kind,
      id: null,
      before: null,
      after,
      affected: {},
      entityId: undefined,
      problem,
      unavailable: [],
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
    };
  }

  const target = requireRecord(list, idField[kind], kind, id as string);
  const modifiedAt = typeof target['modified_at'] === 'number' ? target['modified_at'] : null;

  if (operation === 'delete') {
    const { affected, triples } = affectedOf(
      kind === 'area'
        ? ['device', 'entity']
        : kind === 'floor'
          ? ['area']
          : ['area', 'device', 'entity'],
      (k) => {
        const records = registries.get(k) ?? [];
        if (kind === 'floor') {
          return records.filter((r) => r['floor_id'] === id);
        }
        if (kind === 'area') {
          return records.filter((r) => r['area_id'] === id);
        }
        return records.filter(
          (r) => Array.isArray(r['labels']) && (r['labels'] as unknown[]).includes(id)
        );
      }
    );
    return {
      operation,
      kind,
      id,
      before: simpleRecord[kind](target),
      after: null,
      affected,
      entityId: undefined,
      problem: undefined,
      unavailable: [],
      changed: true,
      hash: hashOf(active, kind, operation, id, {}, modifiedAt, triples),
      write: { command: `config/${kind}_registry/delete`, params: { [`${kind}_id`]: id } },
      verify: async () => {
        const records = await listOf(session, active, kind);
        return {
          after: null,
          differing: [],
          stillPresent: records.some((r) => r[idField[kind]] === id)
        };
      }
    };
  }

  checkRefs(
    [
      ...(typeof request['floor_id'] === 'string'
        ? [{ kind: 'floor' as const, id: request['floor_id'] }]
        : []),
      ...((request['labels'] as string[] | undefined) ?? []).map((l) => ({
        kind: 'label' as const,
        id: l
      }))
    ],
    registries
  );
  const differing = diffFields(request, currentOf(target, request));
  const write = Object.fromEntries(differing.map((key) => [key, request[key]]));
  return {
    operation,
    kind,
    id,
    before: simpleRecord[kind](target),
    after: simpleRecord[kind]({ ...target, ...request }),
    affected: {},
    entityId: undefined,
    problem: undefined,
    unavailable: [],
    changed: differing.length > 0,
    hash: hashOf(active, kind, operation, id, request, modifiedAt, []),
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
  };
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
      throw new NotFoundError(`entity "${id}" does not exist`);
    }
    throw error;
  }
}

function entityRequest(flags: EntityFlags): Record<string, unknown> {
  const request: Record<string, unknown> = {};
  if (flags.name !== undefined || flags.clearName === true) {
    request['name'] = flags.clearName === true ? null : flags.name;
  }
  if (flags.icon !== undefined || flags.clearIcon === true) {
    request['icon'] = flags.clearIcon === true ? null : flags.icon;
  }
  if (flags.area !== undefined || flags.clearArea === true) {
    request['area_id'] = flags.clearArea === true ? null : flags.area;
  }
  if (given(flags.label) || flags.clearLabels === true) {
    request['labels'] = flags.clearLabels === true ? [] : (flags.label ?? []);
  }
  if (given(flags.alias) || flags.clearAliases === true) {
    request['aliases'] = flags.clearAliases === true ? [] : (flags.alias ?? []);
  }
  if (flags.hide === true || flags.unhide === true) {
    request['hidden_by'] = flags.hide === true ? 'user' : null;
  }
  if (flags.disable === true || flags.enable === true) {
    request['disabled_by'] = flags.disable === true ? 'user' : null;
  }
  return request;
}

function deviceRequest(flags: DeviceFlags): Record<string, unknown> {
  const request: Record<string, unknown> = {};
  if (flags.name !== undefined || flags.clearName === true) {
    request['name_by_user'] = flags.clearName === true ? null : flags.name;
  }
  if (flags.area !== undefined || flags.clearArea === true) {
    request['area_id'] = flags.clearArea === true ? null : flags.area;
  }
  if (given(flags.label) || flags.clearLabels === true) {
    request['labels'] = flags.clearLabels === true ? [] : (flags.label ?? []);
  }
  if (flags.disable === true || flags.enable === true) {
    request['disabled_by'] = flags.disable === true ? 'user' : null;
  }
  return request;
}

async function planEntityUpdate(
  session: HaSession,
  active: ActiveContext,
  flags: EntityFlags,
  id: string
): Promise<Plan> {
  const request = entityRequest(flags);
  const wantsRename = flags.newId !== undefined || flags.automaticId === true;

  const [target, entities, areas, labels, stateList] = await Promise.all([
    getEntity(session, active, id),
    listOf(session, active, 'entity'),
    'area_id' in request && request['area_id'] !== null
      ? listOf(session, active, 'area')
      : Promise.resolve(undefined),
    given(flags.label) ? listOf(session, active, 'label') : Promise.resolve(undefined),
    wantsRename ? readList(session, active.token, 'get_states', states) : Promise.resolve(undefined)
  ]);

  checkRefs(
    [
      ...(typeof request['area_id'] === 'string'
        ? [{ kind: 'area' as const, id: request['area_id'] }]
        : []),
      ...((request['labels'] as string[] | undefined) ?? []).map((l) => ({
        kind: 'label' as const,
        id: l
      }))
    ],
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

  const current: Record<string, unknown> = {
    name: target['name'] ?? null,
    icon: target['icon'] ?? null,
    area_id: target['area_id'] ?? null,
    labels: target['labels'] ?? [],
    aliases: target['aliases'] ?? [],
    hidden_by: target['hidden_by'] ?? null,
    disabled_by: target['disabled_by'] ?? null,
    new_entity_id: target['entity_id']
  };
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
  const modifiedAt = typeof target['modified_at'] === 'number' ? target['modified_at'] : null;
  return {
    operation: 'update',
    kind: 'entity',
    id,
    before: entityRecord(target),
    after,
    affected: {},
    entityId,
    problem,
    unavailable,
    changed: differing.length > 0,
    hash:
      problem === undefined && unavailable.length === 0
        ? hashOf(active, 'entity', 'update', id, request, modifiedAt, [])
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
      const storedCurrent: Record<string, unknown> = {
        name: stored['name'] ?? null,
        icon: stored['icon'] ?? null,
        area_id: stored['area_id'] ?? null,
        labels: stored['labels'] ?? [],
        aliases: stored['aliases'] ?? [],
        hidden_by: stored['hidden_by'] ?? null,
        disabled_by: stored['disabled_by'] ?? null,
        new_entity_id: stored['entity_id']
      };
      return {
        after: entityRecord(stored),
        differing: diffFields(
          Object.fromEntries(Object.entries(request).filter(([key]) => key in storedCurrent)),
          storedCurrent
        ).map((key) => displayName[key] ?? key)
      };
    }
  };
}

async function planDeviceUpdate(
  session: HaSession,
  active: ActiveContext,
  flags: DeviceFlags,
  id: string
): Promise<Plan> {
  const request = deviceRequest(flags);
  const [devices, areas, labels] = await Promise.all([
    listOf(session, active, 'device'),
    'area_id' in request && request['area_id'] !== null
      ? listOf(session, active, 'area')
      : Promise.resolve(undefined),
    given(flags.label) ? listOf(session, active, 'label') : Promise.resolve(undefined)
  ]);
  checkRefs(
    [
      ...(typeof request['area_id'] === 'string'
        ? [{ kind: 'area' as const, id: request['area_id'] }]
        : []),
      ...((request['labels'] as string[] | undefined) ?? []).map((l) => ({
        kind: 'label' as const,
        id: l
      }))
    ],
    new Map<Kind, readonly RawRecord[] | undefined>([
      ['area', areas],
      ['label', labels]
    ])
  );
  const target = requireRecord(devices, 'id', 'device', id);
  const modifiedAt = typeof target['modified_at'] === 'number' ? target['modified_at'] : null;
  const differing = diffFields(request, currentOf(target, request));
  const write = Object.fromEntries(differing.map((key) => [key, request[key]]));
  return {
    operation: 'update',
    kind: 'device',
    id,
    before: deviceRecord(target),
    after: deviceRecord({ ...target, ...request }),
    affected: {},
    entityId: undefined,
    problem: undefined,
    unavailable: [],
    changed: differing.length > 0,
    hash: hashOf(active, 'device', 'update', id, request, modifiedAt, []),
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
  };
}

async function runPlan(
  ctx: HactlContext,
  flags: GuardFlags,
  id: string | null,
  build: (session: HaSession, active: ActiveContext) => Promise<Plan>,
  previewHint: string
): Promise<void> {
  const active = await resolveActiveContext(ctx);
  const session = await openHa(ctx.connect, active);
  try {
    const plan = await build(session, active);
    if (flags.dryRun === true) {
      printJson(
        ctx,
        redactData(
          compact({
            operation: plan.operation,
            kind: plan.kind,
            id: plan.id,
            before: plan.before,
            after: plan.after,
            affected: plan.operation === 'delete' ? plan.affected : undefined,
            entityId:
              plan.entityId === undefined
                ? undefined
                : { ...plan.entityId, referencesNotUpdated: true },
            problem: plan.problem,
            changed: plan.changed,
            hash: plan.hash,
            unavailable: plan.unavailable.length === 0 ? undefined : plan.unavailable
          }),
          active.token
        )
      );
      return;
    }
    if (plan.problem !== undefined) {
      throw new ConflictError(plan.problem);
    }
    if (plan.hash === undefined) {
      throw new HaError(
        `${plan.unavailable.join(' and ')} could not be read, so the ${plan.operation} of "${plan.id ?? plan.kind}" cannot be checked`
      );
    }
    if (plan.hash !== (flags.approve as string).toLowerCase()) {
      throw new ConflictError(
        `the registry changed since the --approve hash was made`,
        `Preview it again with \`${previewHint}\`.`
      );
    }
    const result =
      plan.write === undefined
        ? undefined
        : await sendRegistry(session, active, plan.write.command, plan.write.params);
    const check = await plan.verify(result);
    if (check.stillPresent === true) {
      throw new HaError(
        `Home Assistant accepted the delete of "${plan.id}", but the record still exists`
      );
    }
    if (check.differing.length > 0) {
      throw new HaError(
        `the ${plan.operation} of "${plan.id ?? 'the record'}" did not persist: ${check.differing.join(', ')} read back differently`
      );
    }
    const writeResult = result as Record<string, unknown> | undefined;
    printJson(
      ctx,
      redactData(
        compact({
          operation: plan.operation,
          kind: plan.kind,
          id:
            plan.operation === 'create' && writeResult !== undefined
              ? ((writeResult[`${plan.kind}_id`] ?? writeResult['entity_id'] ?? plan.id) as
                  | string
                  | null)
              : plan.id,
          before: plan.before,
          after: plan.operation === 'delete' ? null : (check.after ?? plan.after),
          affected: plan.affected,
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
  } finally {
    session.close();
  }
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
    brief: 'Alias; repeat for more, replaces the whole list',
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
    brief: 'Label ID; repeat for more, replaces the whole list',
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
  brief: 'Alias; repeat for more'
} as const;

const createLabelFlag = {
  ...labelFlags.label,
  brief: 'Label ID; repeat for more'
} as const;

const idPositional = (placeholder: string, brief: string) =>
  ({
    kind: 'tuple',
    parameters: [{ brief, placeholder, parse: String }]
  }) as const;

const redactionHelp = `Credentials are printed as REDACTED; a secret without a recognizable name or
shape cannot be caught.`;

const createApprovalHelp = `Exactly one of --dry-run or --approve <hash> is required. --dry-run only reads
and prints { "operation", "kind", "id", "before", "after", "problem", "changed",
"hash" } (absent fields omitted). --approve <hash> needs an admin token,
rechecks the hash immediately before writing, fails with conflict on mismatch
or a name clash, and prints { "operation", "kind", "id", "before", "after",
"affected", "verified": true } after reading the created record back.

${redactionHelp}`;

const updateApprovalHelp = `At least one field flag is required; combining a flag with its --clear-*
counterpart or opposing toggle fails with usage_error, and an unknown ID fails
with not_found. Exactly one of --dry-run or --approve <hash> is required.
--dry-run only reads and prints { "operation", "kind", "id", "before", "after",
"changed", "hash" } (absent fields omitted). --approve <hash> needs an admin
token, rechecks the hash covering the request and modification time immediately
before writing, fails with conflict on mismatch, writes nothing when stored
values already match, and prints { "operation", "kind", "id", "before", "after",
"affected", "verified": true } after reading back. The output is the only record
of the previous state.

${redactionHelp}`;

const deleteApprovalHelp = `An unknown ID fails with not_found. Exactly one of --dry-run or --approve
<hash> is required. --dry-run only reads and prints { "operation", "kind", "id",
"before", "after", "affected", "changed", "hash" } (absent fields omitted).
--approve <hash> needs an admin token, rechecks the hash covering the target and
affected records immediately before deleting, fails with conflict on mismatch,
and prints { "operation", "kind", "id", "before", "after", "affected",
"verified": true } after confirming the record is gone. The output is the only
record of the previous state — a deleted record cannot be recreated with the
same ID.

${redactionHelp}`;

const areaCreateCommand = buildCommand<AreaCreateFlags, [], HactlContext>({
  docs: {
    brief: 'Create an area after preview',
    fullDescription: `Create an area after preview

Creates an area with --name and optional --floor, --icon, --alias and --label
flags. The floor and labels must exist (otherwise not_found). A name already in
use is reported in the preview with no approval hash.

${createApprovalHelp}

Replace the example values with ones for your instance.

  hactl registry area create --name Kitchen --floor upstairs --dry-run`
  },
  parameters: {
    flags: {
      ...guardFlags,
      name: requiredNameFlag,
      floor: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'Floor ID',
        placeholder: 'floor-id'
      },
      icon: iconFlag.icon,
      alias: createAliasFlag,
      label: createLabelFlag
    },
    positional: { kind: 'tuple', parameters: [] }
  },
  async func(flags) {
    guard(flags);
    await runPlan(
      this,
      flags,
      null,
      (session, active) => planSimple(session, active, 'area', 'create', flags, null),
      'hactl registry area create --dry-run'
    );
  }
});

const areaUpdateCommand = buildCommand<AreaFlags, [string], HactlContext>({
  docs: {
    brief: 'Update an area after preview',
    fullDescription: `Update an area after preview

Updates area <area-id>, changing only the given fields: --name,
--floor/--clear-floor, --icon/--clear-icon, --alias/--clear-aliases and
--label/--clear-labels; repeated --alias and --label replace the whole list.
The floor and labels must exist.

${updateApprovalHelp}

Replace the example IDs with ones from your instance.

  hactl registry area update kitchen --floor upstairs --dry-run`
  },
  parameters: {
    flags: {
      ...guardFlags,
      name: optionalNameFlag,
      floor: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'Floor ID',
        placeholder: 'floor-id'
      },
      clearFloor: { kind: 'boolean', optional: true, brief: 'Remove the floor assignment' },
      ...iconFlag,
      ...aliasFlags,
      ...labelFlags
    },
    positional: idPositional('area-id', 'Area ID to update')
  },
  async func(flags, id) {
    guard(flags);
    refuseBoth(
      flags as unknown as Record<string, unknown>,
      ['floor', 'clearFloor'],
      ['icon', 'clearIcon'],
      ['alias', 'clearAliases'],
      ['label', 'clearLabels'],
      ['name', 'clearName']
    );
    if (
      [
        'name',
        'floor',
        'clearFloor',
        'icon',
        'clearIcon',
        'alias',
        'clearAliases',
        'label',
        'clearLabels'
      ].every((key) => !given((flags as unknown as Record<string, unknown>)[key]))
    ) {
      throw new UsageError('at least one field flag is required');
    }
    await runPlan(
      this,
      flags,
      id,
      (session, active) => planSimple(session, active, 'area', 'update', flags, id),
      `hactl registry area update ${id} --dry-run`
    );
  }
});

const areaDeleteCommand = buildCommand<GuardFlags, [string], HactlContext>({
  docs: {
    brief: 'Delete an area after preview',
    fullDescription: `Delete an area after preview

Deletes area <area-id>. The preview lists the entities and devices whose area
assignment is cleared.

${deleteApprovalHelp}

Replace the example ID with one from your instance.

  hactl registry area delete kitchen --dry-run`
  },
  parameters: {
    flags: { ...guardFlags },
    positional: idPositional('area-id', 'Area ID to delete')
  },
  async func(flags, id) {
    guard(flags);
    await runPlan(
      this,
      flags,
      id,
      (session, active) => planSimple(session, active, 'area', 'delete', {}, id),
      `hactl registry area delete ${id} --dry-run`
    );
  }
});

const floorCreateCommand = buildCommand<FloorCreateFlags, [], HactlContext>({
  docs: {
    brief: 'Create a floor after preview',
    fullDescription: `Create a floor after preview

Creates a floor with --name and optional --level (whole number), --icon and
--alias flags. A name already in use is reported in the preview with no approval
hash.

${createApprovalHelp}

Replace the example values with ones for your instance.

  hactl registry floor create --name "Top floor" --level 2 --dry-run`
  },
  parameters: {
    flags: {
      ...guardFlags,
      name: requiredNameFlag,
      level: {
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
      },
      icon: iconFlag.icon,
      alias: createAliasFlag
    },
    positional: { kind: 'tuple', parameters: [] }
  },
  async func(flags) {
    guard(flags);
    await runPlan(
      this,
      flags,
      null,
      (session, active) => planSimple(session, active, 'floor', 'create', flags, null),
      'hactl registry floor create --dry-run'
    );
  }
});

const floorUpdateCommand = buildCommand<FloorFlags, [string], HactlContext>({
  docs: {
    brief: 'Update a floor after preview',
    fullDescription: `Update a floor after preview

Updates floor <floor-id>, changing only the given fields: --name,
--level/--clear-level, --icon/--clear-icon and --alias/--clear-aliases; repeated
--alias replaces the whole list.

${updateApprovalHelp}

Replace the example ID with one from your instance.

  hactl registry floor update upstairs --level 2 --dry-run`
  },
  parameters: {
    flags: {
      ...guardFlags,
      name: optionalNameFlag,
      level: {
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
      },
      clearLevel: { kind: 'boolean', optional: true, brief: 'Remove the level' },
      ...iconFlag,
      ...aliasFlags
    },
    positional: idPositional('floor-id', 'Floor ID to update')
  },
  async func(flags, id) {
    guard(flags);
    refuseBoth(
      flags as unknown as Record<string, unknown>,
      ['level', 'clearLevel'],
      ['icon', 'clearIcon'],
      ['alias', 'clearAliases']
    );
    if (
      ['name', 'level', 'clearLevel', 'icon', 'clearIcon', 'alias', 'clearAliases'].every(
        (key) => !given((flags as unknown as Record<string, unknown>)[key])
      )
    ) {
      throw new UsageError('at least one field flag is required');
    }
    await runPlan(
      this,
      flags,
      id,
      (session, active) => planSimple(session, active, 'floor', 'update', flags, id),
      `hactl registry floor update ${id} --dry-run`
    );
  }
});

const floorDeleteCommand = buildCommand<GuardFlags, [string], HactlContext>({
  docs: {
    brief: 'Delete a floor after preview',
    fullDescription: `Delete a floor after preview

Deletes floor <floor-id>. The preview lists the areas whose floor assignment is
cleared.

${deleteApprovalHelp}

Replace the example ID with one from your instance.

  hactl registry floor delete upstairs --dry-run`
  },
  parameters: {
    flags: { ...guardFlags },
    positional: idPositional('floor-id', 'Floor ID to delete')
  },
  async func(flags, id) {
    guard(flags);
    await runPlan(
      this,
      flags,
      id,
      (session, active) => planSimple(session, active, 'floor', 'delete', {}, id),
      `hactl registry floor delete ${id} --dry-run`
    );
  }
});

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

const labelCreateCommand = buildCommand<LabelCreateFlags, [], HactlContext>({
  docs: {
    brief: 'Create a label after preview',
    fullDescription: `Create a label after preview

Creates a label with --name and optional --color (#RRGGBB or a theme color name),
--icon and --description. A name already in use is reported in the preview with
no approval hash.

${createApprovalHelp}

Replace the example values with ones for your instance.

  hactl registry label create --name outdoor --color green --dry-run`
  },
  parameters: {
    flags: {
      ...guardFlags,
      name: requiredNameFlag,
      color: {
        kind: 'parsed',
        parse: parseColor,
        optional: true,
        brief: '#RRGGBB or a theme color name',
        placeholder: 'color'
      },
      icon: iconFlag.icon,
      description: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'Description',
        placeholder: 'text'
      }
    },
    positional: { kind: 'tuple', parameters: [] }
  },
  async func(flags) {
    guard(flags);
    await runPlan(
      this,
      flags,
      null,
      (session, active) => planSimple(session, active, 'label', 'create', flags, null),
      'hactl registry label create --dry-run'
    );
  }
});

const labelUpdateCommand = buildCommand<LabelFlags, [string], HactlContext>({
  docs: {
    brief: 'Update a label after preview',
    fullDescription: `Update a label after preview

Updates label <label-id>, changing only the given fields: --name,
--color/--clear-color (#RRGGBB or a theme color name), --icon/--clear-icon and
--description/--clear-description.

${updateApprovalHelp}

Replace the example ID with one from your instance.

  hactl registry label update night --color '#336699' --dry-run`
  },
  parameters: {
    flags: {
      ...guardFlags,
      name: optionalNameFlag,
      color: {
        kind: 'parsed',
        parse: parseColor,
        optional: true,
        brief: '#RRGGBB or a theme color name',
        placeholder: 'color'
      },
      clearColor: { kind: 'boolean', optional: true, brief: 'Remove the color' },
      ...iconFlag,
      description: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'Description',
        placeholder: 'text'
      },
      clearDescription: { kind: 'boolean', optional: true, brief: 'Remove the description' }
    },
    positional: idPositional('label-id', 'Label ID to update')
  },
  async func(flags, id) {
    guard(flags);
    refuseBoth(
      flags as unknown as Record<string, unknown>,
      ['color', 'clearColor'],
      ['icon', 'clearIcon'],
      ['description', 'clearDescription']
    );
    if (
      ['name', 'color', 'clearColor', 'icon', 'clearIcon', 'description', 'clearDescription'].every(
        (key) => !given((flags as unknown as Record<string, unknown>)[key])
      )
    ) {
      throw new UsageError('at least one field flag is required');
    }
    await runPlan(
      this,
      flags,
      id,
      (session, active) => planSimple(session, active, 'label', 'update', flags, id),
      `hactl registry label update ${id} --dry-run`
    );
  }
});

const labelDeleteCommand = buildCommand<GuardFlags, [string], HactlContext>({
  docs: {
    brief: 'Delete a label after preview',
    fullDescription: `Delete a label after preview

Deletes label <label-id>. The preview lists the areas, devices and entities the
label is removed from.

${deleteApprovalHelp}

Replace the example ID with one from your instance.

  hactl registry label delete night --dry-run`
  },
  parameters: {
    flags: { ...guardFlags },
    positional: idPositional('label-id', 'Label ID to delete')
  },
  async func(flags, id) {
    guard(flags);
    await runPlan(
      this,
      flags,
      id,
      (session, active) => planSimple(session, active, 'label', 'delete', {}, id),
      `hactl registry label delete ${id} --dry-run`
    );
  }
});

const entityUpdateCommand = buildCommand<EntityFlags, [string], HactlContext>({
  docs: {
    brief: 'Update entity metadata after preview',
    fullDescription: `Update entity metadata after preview

Updates entity <entity-id> metadata, changing only the given fields:
--name/--clear-name (a cleared name falls back to Home Assistant's default),
--icon/--clear-icon, --area/--clear-area, --alias/--clear-aliases and
--label/--clear-labels (repeated flags replace the whole list), --hide/--unhide,
--disable/--enable, and --new-id/--automatic-id. The area and labels must exist.

--new-id takes a full entity ID; --automatic-id asks Home Assistant to propose
one for the pending name and area. The preview adds "entityId" with the
resulting ID and reports a collision or a different domain in "problem" (with no
"hash") — automations, scripts and dashboards still referring to the old ID are
not updated. If Home Assistant cannot propose an ID, "unavailable" lists
"automaticId", no "hash" is given, and --approve fails with ha_error. Enabling a
disabled entity may report "requireRestart" or "reloadDelay".

${updateApprovalHelp}

Replace the example entity ID with one from your instance.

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
    guard(flags);
    if (!entityIdPattern.test(id)) {
      throw new UsageError(`the target must be an entity ID such as light.name, not "${id}"`);
    }
    refuseBoth(
      flags as unknown as Record<string, unknown>,
      ['name', 'clearName'],
      ['icon', 'clearIcon'],
      ['area', 'clearArea'],
      ['label', 'clearLabels'],
      ['alias', 'clearAliases'],
      ['hide', 'unhide'],
      ['disable', 'enable'],
      ['newId', 'automaticId']
    );
    if (
      [
        'name',
        'clearName',
        'icon',
        'clearIcon',
        'area',
        'clearArea',
        'label',
        'clearLabels',
        'alias',
        'clearAliases',
        'hide',
        'unhide',
        'disable',
        'enable',
        'newId',
        'automaticId'
      ].every((key) => !given((flags as unknown as Record<string, unknown>)[key]))
    ) {
      throw new UsageError('at least one field flag is required');
    }
    await runPlan(
      this,
      flags,
      id,
      (session, active) => planEntityUpdate(session, active, flags, id),
      `hactl registry entity update ${id} --dry-run`
    );
  }
});

const deviceUpdateCommand = buildCommand<DeviceFlags, [string], HactlContext>({
  docs: {
    brief: 'Update device metadata after preview',
    fullDescription: `Update device metadata after preview

Updates device <device-id> metadata, changing only the given fields:
--name/--clear-name (the custom name; clearing it falls back to the
integration's name), --area/--clear-area, --label/--clear-labels (repeated flags
replace the whole list) and --disable/--enable. The area and labels must exist.
Home Assistant refuses composite devices.

${updateApprovalHelp}

Replace the example IDs with ones from your instance.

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
    guard(flags);
    refuseBoth(
      flags as unknown as Record<string, unknown>,
      ['name', 'clearName'],
      ['area', 'clearArea'],
      ['label', 'clearLabels'],
      ['disable', 'enable']
    );
    if (
      ['name', 'clearName', 'area', 'clearArea', 'label', 'clearLabels', 'disable', 'enable'].every(
        (key) => !given((flags as unknown as Record<string, unknown>)[key])
      )
    ) {
      throw new UsageError('at least one field flag is required');
    }
    await runPlan(
      this,
      flags,
      id,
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
      routes: { create: areaCreateCommand, update: areaUpdateCommand, delete: areaDeleteCommand },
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
        delete: floorDeleteCommand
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
        delete: labelDeleteCommand
      },
      docs: {
        brief: 'Manage labels',
        fullDescription:
          'Manage labels\n\nCreate, update and delete labels after a previewed approval.'
      }
    }),
    entity: buildRouteMap<'update', HactlContext>({
      routes: { update: entityUpdateCommand },
      docs: {
        brief: 'Manage entity metadata',
        fullDescription:
          'Manage entity metadata\n\nUpdate entity metadata after a previewed approval.'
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

Creates, updates and deletes areas, floors and labels, and updates entity and
device metadata — the organization \`hactl get\` and \`hactl search\` report.
Exact IDs come from \`hactl get areas\`, \`floors\`, \`labels\`, \`entities\` and
\`devices\`. Every command requires --dry-run or --approve <hash>: the dry run
prints the redacted before/after state, the records a delete clears, and a hash;
the approval rechecks it immediately before writing. All writes need an admin
token. See each command's --help.`
  }
});
