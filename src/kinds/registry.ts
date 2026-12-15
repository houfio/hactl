import { type } from 'arktype';
import { configHash, formDiff, type Reference } from '../apply/store.ts';
import type { Desired, LiveRead, PresentLive } from '../apply/types.ts';
import { ConflictError, ConfigError, HaCommandError, UsageError } from '../core/errors.ts';
import { compact } from '../core/util.ts';
import { text } from '../core/util.ts';
import { parseResult, readHa, type ReadName } from '../ha/http.ts';
import { renameKinds, relatedOf } from '../ha/related.ts';
import type { HaSession } from '../ha/websocket.ts';
import type { FileSync, WriteEnv, WriteMethods } from './kind.ts';

type RegistryKind = 'area' | 'floor' | 'label' | 'entity' | 'device';

type RawRecord = Record<string, unknown>;

/** A file field and the HA registry field it maps to. */
interface FieldDef {
  readonly file: string;
  readonly ha: string;
  readonly type: 'text' | 'int' | 'list' | 'bool';
}

const fieldDefs: Record<RegistryKind, readonly FieldDef[]> = {
  area: [
    { file: 'name', ha: 'name', type: 'text' },
    { file: 'floor', ha: 'floor_id', type: 'text' },
    { file: 'icon', ha: 'icon', type: 'text' },
    { file: 'aliases', ha: 'aliases', type: 'list' },
    { file: 'labels', ha: 'labels', type: 'list' }
  ],
  floor: [
    { file: 'name', ha: 'name', type: 'text' },
    { file: 'level', ha: 'level', type: 'int' },
    { file: 'icon', ha: 'icon', type: 'text' },
    { file: 'aliases', ha: 'aliases', type: 'list' }
  ],
  label: [
    { file: 'name', ha: 'name', type: 'text' },
    { file: 'description', ha: 'description', type: 'text' },
    { file: 'color', ha: 'color', type: 'text' },
    { file: 'icon', ha: 'icon', type: 'text' }
  ],
  entity: [
    { file: 'name', ha: 'name', type: 'text' },
    { file: 'icon', ha: 'icon', type: 'text' },
    { file: 'area', ha: 'area_id', type: 'text' },
    { file: 'labels', ha: 'labels', type: 'list' },
    { file: 'aliases', ha: 'aliases', type: 'list' },
    { file: 'hidden', ha: 'hidden_by', type: 'bool' },
    { file: 'disabled', ha: 'disabled_by', type: 'bool' }
  ],
  device: [
    { file: 'name', ha: 'name_by_user', type: 'text' },
    { file: 'area', ha: 'area_id', type: 'text' },
    { file: 'labels', ha: 'labels', type: 'list' },
    { file: 'disabled', ha: 'disabled_by', type: 'bool' }
  ]
};

/** The list field of a registry record: the id its delete/create/update calls address. */
const idField: Record<RegistryKind, string> = {
  area: 'area_id',
  floor: 'floor_id',
  label: 'label_id',
  entity: 'entity_id',
  device: 'id'
};

const listRead: Record<RegistryKind, ReadName> = {
  area: 'areaRegistry',
  floor: 'floorRegistry',
  label: 'labelRegistry',
  entity: 'entityRegistry',
  device: 'deviceRegistry'
};

const listOf = (session: HaSession, kind: RegistryKind) =>
  readHa(session, listRead[kind]) as Promise<readonly RawRecord[]>;

/** The value a sync file assigns to a field it omits: cleared. */
const clearedField = (field: FieldDef): unknown => {
  switch (field.type) {
    case 'list':
      return [];
    case 'bool':
      return false;
    case 'text':
    case 'int':
      return null;
  }
};

/** Sync files describe the whole record: an omitted field means cleared, `entityId` is refused. */
const registryFileInput =
  (kind: RegistryKind) =>
  (input: Record<string, unknown>, path: string): Record<string, unknown> => {
    if (kind === 'entity' && 'entityId' in input) {
      throw new ConfigError(
        `"${path}" sets entityId, which sync files cannot rename`,
        'Rename the entity in Home Assistant or with `hactl apply entity`, then run `hactl sync pull`.'
      );
    }
    return {
      ...Object.fromEntries(fieldDefs[kind].map((field) => [field.file, clearedField(field)])),
      ...input
    };
  };

const entityTracking = {
  stableId: (live: PresentLive): string => String((live.raw as RawRecord)['id']),
  currentId: async ({ session }: WriteEnv, stableId: string) => {
    const entry = (await listOf(session, 'entity')).find((item) => item['id'] === stableId);
    const entityId = entry?.['entity_id'];
    return typeof entityId === 'string' ? entityId : undefined;
  }
};

const folders: Record<RegistryKind, string> = {
  floor: 'floors',
  label: 'labels',
  area: 'areas',
  device: 'devices',
  entity: 'entities'
};

/** The sync spec of the registry kinds; `order` is its write rank. */
export const registrySync = (kind: RegistryKind, order: number): FileSync => ({
  folder: folders[kind],
  representation: `Registry metadata as YAML (${fieldDefs[kind].map((field) => field.file).join(', ')}). Push replaces the record: omitted fields are cleared.`,
  order,
  fileInput: registryFileInput(kind),
  ...(creatable.has(kind) ? { provides: (id: string) => [{ kind, id }] } : {}),
  ...(kind === 'device' || kind === 'entity' ? { keep: true as const } : {}),
  ...(kind === 'entity'
    ? {
        tracking: entityTracking,
        awaitsEntities: true as const,
        notFoundHint: 'only entities with a unique ID have registry metadata'
      }
    : {})
});

/** The stored record in file form: the fields `get` prints for one item except `id`. */
const fileForm = (kind: RegistryKind, record: RawRecord): Record<string, unknown> =>
  compact(
    Object.fromEntries(
      fieldDefs[kind].map((field): [string, unknown] => {
        const raw = record[field.ha];
        switch (field.type) {
          case 'text':
            return [field.file, text(raw)];
          case 'int':
            return [field.file, typeof raw === 'number' ? raw : undefined];
          case 'list':
            return [
              field.file,
              (Array.isArray(raw) ? raw : []).filter((item): item is string => item !== null)
            ];
          case 'bool':
            return [field.file, raw == null ? undefined : true];
        }
      })
    )
  ) as Record<string, unknown>;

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
  'config_entry_id?': 'string | null'
});

async function getEntityRecord(session: HaSession, id: string): Promise<RawRecord | undefined> {
  const command = 'config/entity_registry/get';
  try {
    return parseResult(entityExtended, await session.send(command, { entity_id: id }), command);
  } catch (error) {
    if (error instanceof HaCommandError && error.haCode === 'not_found') {
      return undefined;
    }
    throw error;
  }
}

interface RegistryWrite {
  readonly params: Record<string, unknown>;
  readonly newEntityId?: string;
}

/** Validates a file value against its field type and gives the HA param value. */
const paramValue = (field: FieldDef, value: unknown, source: string): unknown => {
  const clear = () => {
    switch (field.type) {
      case 'list':
        return [];
      case 'bool':
      case 'text':
      case 'int':
        return null;
    }
  };
  if (value === null || (field.type === 'bool' && value === false)) {
    return clear();
  }
  switch (field.type) {
    case 'text':
      if (typeof value === 'string') {
        return value;
      }
      break;
    case 'int':
      if (typeof value === 'number' && Number.isInteger(value)) {
        return value;
      }
      break;
    case 'list':
      if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
        return value;
      }
      break;
    case 'bool':
      if (value === true) {
        return 'user';
      }
      break;
  }
  const expected =
    field.type === 'list'
      ? 'a list of strings'
      : field.type === 'int'
        ? 'an integer'
        : `a ${field.type === 'bool' ? 'boolean' : 'string'} or null`;
  throw new UsageError(`${source}: field "${field.file}" must be ${expected}`);
};

/** Normalizes a file value to its file-form shape (cleared text/int/bool fields disappear). */
const formValue = (field: FieldDef, value: unknown): unknown => {
  if (field.type === 'list') {
    return value === null ? [] : value;
  }
  if (field.type === 'bool') {
    return value === true ? true : undefined;
  }
  return value === null ? undefined : value;
};

/** The registry references provided (non-null) fields make: floor/area/label assignments. */
function refsOf(kind: RegistryKind, file: Record<string, unknown>): Reference[] {
  const refs: Reference[] = [];
  const fields = fieldDefs[kind];
  for (const field of fields) {
    if (!(field.file in file)) {
      continue;
    }
    const value = file[field.file];
    if (field.ha === 'floor_id' && typeof value === 'string') {
      refs.push({ path: field.file, kind: 'floor', id: value });
    }
    if (field.ha === 'area_id' && typeof value === 'string') {
      refs.push({ path: field.file, kind: 'area', id: value });
    }
    if (field.ha === 'labels' && Array.isArray(value)) {
      refs.push(
        ...value
          .filter((item): item is string => typeof item === 'string')
          .map((id) => ({ path: field.file, kind: 'label' as const, id }))
      );
    }
  }
  return refs;
}

const entityIdPattern = /^[a-z0-9_]+\.[a-z0-9_]+$/;

/** Parses and validates the input mapping into merged form, params and refs. */
function prepareRegistry(
  kind: RegistryKind,
  id: string,
  file: Record<string, unknown>,
  live: LiveRead<Record<string, unknown>, RawRecord>
): Desired<Record<string, unknown>, RegistryWrite> {
  const fields = fieldDefs[kind];
  const known = new Set(fields.map((field) => field.file));
  if (kind === 'entity') {
    known.add('entityId');
  }
  for (const key of Object.keys(file)) {
    if (!known.has(key)) {
      throw new UsageError(`unknown ${kind} field "${key}": allowed are ${[...known].join(', ')}`);
    }
  }
  const params: Record<string, unknown> = {};
  // HA fills omitted list fields with []; seed them so a create verifies.
  const merged: Record<string, unknown> = live.absent
    ? Object.fromEntries(
        fields.filter((field) => field.type === 'list').map((field) => [field.file, []])
      )
    : { ...live.form };
  let newEntityId: string | undefined;
  for (const field of fields) {
    if (!(field.file in file)) {
      continue;
    }
    const value = file[field.file];
    params[field.ha] = paramValue(field, value, 'the file');
    const normalized = formValue(field, value);
    if (normalized === undefined) {
      delete merged[field.file];
    } else {
      merged[field.file] = normalized;
    }
  }
  let preview: Desired['preview'];
  if (kind === 'entity' && 'entityId' in file) {
    const value = file['entityId'];
    if (value === null) {
      throw new UsageError('entityId cannot be null: leave it out to keep the entity ID');
    }
    if (typeof value !== 'string' || !entityIdPattern.test(value)) {
      throw new UsageError('entityId must be an entity ID in <domain>.<id> form');
    }
    if (value !== id) {
      newEntityId = value;
      preview = { entityId: { new: value, references: 'not updated' } };
    }
  }
  if (live.absent && creatable.has(kind) && typeof merged['name'] !== 'string') {
    throw new UsageError(`creating a ${kind} requires "name" in the file`);
  }
  return {
    form: merged,
    // A rename writes without changing the file form.
    changed: newEntityId !== undefined,
    write: {
      params,
      ...(newEntityId === undefined ? {} : { newEntityId })
    },
    refs: refsOf(kind, file),
    preview
  };
}

const creatable = new Set<RegistryKind>(['area', 'floor', 'label']);

/** Records of other registries that lose the deleted record. */
const dependents: Record<
  'area' | 'floor' | 'label',
  {
    readonly kinds: readonly RegistryKind[];
    readonly matches: (record: RawRecord, id: string) => boolean;
  }
> = {
  area: { kinds: ['device', 'entity'], matches: (r, id) => r['area_id'] === id },
  floor: { kinds: ['area'], matches: (r, id) => r['floor_id'] === id },
  label: {
    kinds: ['area', 'device', 'entity'],
    matches: (r, id) => Array.isArray(r['labels']) && (r['labels'] as unknown[]).includes(id)
  }
};

export function registryEditHelp(kind: RegistryKind) {
  const fields = fieldDefs[kind].map((field) => field.file).join(', ');
  const note = creatable.has(kind)
    ? 'Create with name. Use the ID assigned by Home Assistant in the result.'
    : kind === 'entity'
      ? 'Use entityId to rename the entity. Only orphaned entries can be deleted.'
      : 'Devices must already exist and cannot be deleted here.';
  return `Editable fields: ${fields}. Omitted fields are preserved; null clears a nullable field. ${note}`;
}

export const registryWrite = (
  kind: RegistryKind
): WriteMethods<Record<string, unknown>, RawRecord, RegistryWrite, Record<string, unknown>> => ({
  canCreate: creatable.has(kind),
  canDelete: kind !== 'device',

  checkId(id) {
    if (kind === 'entity' && !entityIdPattern.test(id)) {
      throw new UsageError(`"${id}" is not an entity ID in <domain>.<id> form`);
    }
  },

  async read({ session }, id) {
    if (kind === 'entity') {
      const record = await getEntityRecord(session, id);
      if (record === undefined) {
        return { absent: true };
      }
      const form = fileForm('entity', record);
      return { absent: false, form, hash: configHash(form), raw: record };
    }
    const records = await listOf(session, kind);
    const record = records.find((item) => item[idField[kind]] === id);
    if (record === undefined) {
      return { absent: true };
    }
    const form = fileForm(kind, record);
    return { absent: false, form, hash: configHash(form), raw: record };
  },

  async prepare(_env, id, input, live) {
    return prepareRegistry(kind, id, input, live);
  },

  async check({ session }, id, operation, live, desired) {
    if (operation === 'delete' && kind === 'entity') {
      await checkEntityDelete(session, id, live);
      return;
    }
    if (operation === 'create' && desired !== undefined) {
      const name = desired.form['name'];
      const records = await listOf(session, kind);
      const clash = records.find((record) => {
        const recordName = record['name'];
        return (
          typeof recordName === 'string' &&
          typeof name === 'string' &&
          recordName.toLowerCase() === name.toLowerCase()
        );
      });
      if (clash !== undefined) {
        throw new ConflictError(
          `the name "${String(name)}" is already used by ${kind} "${String(clash[idField[kind]])}"`
        );
      }
      return;
    }
    if (operation === 'update' && kind === 'entity' && desired !== undefined) {
      const { newEntityId } = desired.write;
      if (newEntityId !== undefined) {
        await checkEntityRename(session, id, newEntityId, live);
      }
    }
  },

  async diff({ session }, id, live, desired) {
    const paths = formDiff(live.absent ? {} : live.form, desired?.form ?? {});
    if (desired !== undefined || kind === 'device') {
      return { diff: paths };
    }
    let affected: Record<string, readonly string[]> = {};
    if (kind === 'entity') {
      const related = renameKinds(await relatedOf(session, 'entity', id));
      affected = Object.fromEntries(Object.entries(related).filter(([, ids]) => ids.length > 0));
    } else {
      const { kinds, matches } = dependents[kind];
      const lists = await Promise.all(kinds.map((dependent) => listOf(session, dependent)));
      for (const [index, dependent] of kinds.entries()) {
        const ids = lists[index]!.filter((record) => matches(record, id))
          .map((record) => String(record[idField[dependent]]))
          .sort();
        if (ids.length > 0) {
          affected[dependent] = ids;
        }
      }
    }
    return { diff: paths, affected };
  },

  async write({ session }, id, desired, live) {
    if (desired === undefined) {
      const params = kind === 'entity' ? { entity_id: id } : { [idField[kind]]: id };
      const command =
        kind === 'entity' ? 'config/entity_registry/remove' : `config/${kind}_registry/delete`;
      await session.send(command, params);
      return {};
    }
    const write = desired.write;
    if (live.absent) {
      // HA 2026.12 rejects icon: null on area create; omitted fields default cleared anyway.
      const params = Object.fromEntries(
        Object.entries(write.params).filter(([, value]) => value !== null)
      );
      const created = (await session.send(`config/${kind}_registry/create`, params)) as RawRecord;
      return { id: String(created[idField[kind]]) };
    }
    const params = { ...write.params };
    if (write.newEntityId !== undefined) {
      params['new_entity_id'] = write.newEntityId;
    }
    const idKey = kind === 'device' ? 'device_id' : idField[kind];
    await session.send(`config/${kind}_registry/update`, {
      [idKey]: id,
      ...params
    });
    return write.newEntityId === undefined ? {} : { id: write.newEntityId };
  }
});

/** The orphan rule: only a restored, unprovided or plain-state-less entity may be deleted. */
async function checkEntityDelete(
  session: HaSession,
  id: string,
  live: LiveRead<Record<string, unknown>, RawRecord>
): Promise<void> {
  const record = live.absent ? undefined : live.raw;
  const states = await readHa(session, 'states');
  const liveState = states.find((state) => state['entity_id'] === id);
  let orphan = liveState !== undefined && liveState['attributes']['restored'] === true;
  let uncertain = false;
  if (liveState === undefined && record !== undefined) {
    const configEntryId = record['config_entry_id'];
    if (typeof configEntryId === 'string' && configEntryId !== '') {
      const entries = await readHa(session, 'configEntries');
      const providing = entries.find((entry) => entry.entry_id === configEntryId);
      orphan = providing === undefined || providing.state !== 'loaded';
    } else if (record['disabled_by'] == null) {
      orphan = true;
    } else {
      // A disabled YAML-platform entity has no state and no config entry to judge by.
      uncertain = true;
    }
  }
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
}

/** A rename is refused when another domain, registry entry or live state owns the new ID. */
async function checkEntityRename(
  session: HaSession,
  id: string,
  newEntityId: string,
  live: LiveRead<Record<string, unknown>, RawRecord>
): Promise<void> {
  const check = (problem: string): ConflictError =>
    new ConflictError(`entityId "${newEntityId}" ${problem}`);
  if (newEntityId.split('.')[0] !== id.split('.')[0]) {
    throw check(`has a different domain than "${id}"`);
  }
  const record = live.absent ? undefined : live.raw;
  const [entities, states] = await Promise.all([
    listOf(session, 'entity'),
    readHa(session, 'states')
  ]);
  if (entities.some((e) => e['entity_id'] === newEntityId && e['id'] !== record?.['id'])) {
    throw check('is already registered to another entity');
  }
  if (states.some((state) => state['entity_id'] === newEntityId)) {
    throw check('is already used by a live state');
  }
}

/** The shared `get <plural>` help body of the registry kinds. */
export const registryHelp = (fields: readonly string[], details: string): string =>
  `Prints a JSON array sorted by "id", or [] if none exist. With an ID, prints one
object or fails with not_found.
Fields: ${fields.map((field) => `"${field}"`).join(', ')}. An ID adds ${details}.
Absent fields are omitted.

--limit caps the list. --count prints {"count": n}. Neither can be used with an ID,
and they cannot be combined.`;
