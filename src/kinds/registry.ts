import { isDeepStrictEqual } from 'node:util';
import { type } from 'arktype';
import { configHash, formDiff, type Reference } from '../apply/store.ts';
import type { Desired, LiveRead, PresentLive } from '../apply/types.ts';
import { ConflictError, ConfigError, NotFoundError, UsageError } from '../core/errors.ts';
import { compact, isObject, text } from '../core/util.ts';
import { parseResult, type HaReader } from '../ha/http.ts';
import { renameKinds, relatedOf } from '../ha/related.ts';
import type { ReadResults } from '../ha/schemas.ts';
import type { HaSession } from '../ha/websocket.ts';
import type { FileSync, WriteEnv, WriteMethods } from './kind.ts';

export type NamedRegistry = 'area' | 'floor' | 'label';

/** Null means ambiguous ownership, not an available ID for a new provider. */
export function registryOwners(rows: ReadResults['entityRegistry'], platform?: string) {
  const owners = new Map<string, (typeof rows)[number] | null>();
  for (const row of rows) {
    if (
      !row.platform ||
      !row.unique_id ||
      (platform ? row.platform !== platform : row.config_entry_id)
    )
      continue;
    const key = `${row.platform}.${row.unique_id}`;
    owners.set(key, owners.has(key) ? null : row);
  }
  return owners;
}
type RegistryKind = NamedRegistry | 'entity' | 'device';

type RawRecord = Record<string, unknown>;

/** A file field and the HA registry field it maps to. */
interface FieldDef {
  readonly file: string;
  readonly ha: string;
  readonly type: 'text' | 'entity' | 'int' | 'list' | 'flag';
}

const fieldDefs: Record<RegistryKind, readonly FieldDef[]> = {
  area: [
    { file: 'name', ha: 'name', type: 'text' },
    { file: 'floor', ha: 'floor_id', type: 'text' },
    { file: 'icon', ha: 'icon', type: 'text' },
    { file: 'aliases', ha: 'aliases', type: 'list' },
    { file: 'labels', ha: 'labels', type: 'list' },
    { file: 'temperatureEntity', ha: 'temperature_entity_id', type: 'entity' },
    { file: 'humidityEntity', ha: 'humidity_entity_id', type: 'entity' }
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
    { file: 'hidden', ha: 'hidden_by', type: 'flag' },
    { file: 'disabled', ha: 'disabled_by', type: 'flag' }
  ],
  device: [
    { file: 'name', ha: 'name_by_user', type: 'text' },
    { file: 'area', ha: 'area_id', type: 'text' },
    { file: 'labels', ha: 'labels', type: 'list' },
    { file: 'disabled', ha: 'disabled_by', type: 'flag' }
  ]
};

/** Why an item is disabled or hidden: `true` for a user, otherwise what did it instead. */
export type Restriction = true | 'integration' | 'device' | 'config_entry';

export function restriction(source: unknown): Restriction | undefined {
  if (source == null) return;
  if (source === 'user') return true;
  // Every other source is a default from when the item was registered, like the integration's.
  return source === 'device' || source === 'config_entry' ? source : 'integration';
}

/** The item's own setting. HA enables an item together with the device or entry that disabled it. */
function ownRestriction(source: unknown) {
  const found = restriction(source);
  return found === 'device' || found === 'config_entry' ? undefined : found;
}

const idField = (kind: RegistryKind) => (kind === 'device' ? 'id' : `${kind}_id`);

export function checkRegistryFilter(
  kind: RegistryKind,
  id: string | undefined,
  records: readonly RawRecord[]
) {
  if (id !== undefined && !records.some((record) => record[idField(kind)] === id))
    throw new NotFoundError(`${kind} "${id}" does not exist`);
}

const listOf = (read: HaReader, kind: RegistryKind): Promise<readonly RawRecord[]> =>
  read(`${kind}Registry`);

function entityFileInput(input: Record<string, unknown>, path: string) {
  if ('entityId' in input) {
    throw new ConfigError(
      `"${path}" sets entityId, which sync files cannot rename`,
      'Rename the entity in Home Assistant or with `hactl apply entity`, then run `hactl sync pull`.'
    );
  }
  return input;
}

const entityTracking = {
  stableId: (live: PresentLive): string => String((live.raw as RawRecord)['id']),
  currentId: async ({ read }: WriteEnv, stableId: string) => {
    const entry = (await listOf(read, 'entity')).find((item) => item['id'] === stableId);
    const entityId = entry?.['entity_id'];
    return typeof entityId === 'string' ? entityId : undefined;
  }
};

const fieldNames = (kind: RegistryKind) => fieldDefs[kind].map((field) => field.file).join(', ');

/** The sync spec of the registry kinds; `order` is its write rank. */
export const registrySync = (kind: RegistryKind, order: number): FileSync => ({
  localReferences: (body) => refsOf(kind, body),
  async deployedReferences({ read }) {
    if (kind === 'floor' || kind === 'label') return [];
    const rows: readonly RawRecord[] = await read(`${kind}Registry`);
    return rows.map((row) => {
      const form = fileForm(kind, row);
      return { id: String(row[idField(kind)]), refs: refsOf(kind, form) };
    });
  },
  async inventory({ read, session }) {
    const rows: readonly RawRecord[] = await read(`${kind}Registry`);
    if (kind !== 'entity') {
      return rows.flatMap((row) => {
        const id = row[idField(kind)];
        if (typeof id !== 'string') return [];
        return [creatable(kind) ? { id } : { id, fields: setFields(kind, row) }];
      });
    }
    const records = await entityRecords(
      session,
      rows.map((row) => String(row['entity_id']))
    );
    return records.flatMap((row) =>
      row
        ? [
            {
              id: String(row['entity_id']),
              stableId: String(row['id']),
              fields: setFields(kind, row)
            }
          ]
        : []
    );
  },
  folder: kind === 'entity' ? 'entities' : `${kind}s`,
  representation: `Registry metadata as YAML (${fieldNames(kind)}), including fields that are not set. Push replaces the record: omitted fields are cleared, just like null.${flagHelp(kind)}`,
  order,
  ...(creatable(kind) ? { provides: (id: string) => [{ kind, id }] } : { keep: true as const }),
  ...(kind === 'entity'
    ? {
        fileInput: entityFileInput,
        tracking: entityTracking,
        awaitsEntities: true as const,
        notFoundHint: 'only entities with a unique ID have registry metadata'
      }
    : {})
});

function registryList(kind: RegistryKind, field: string, raw: unknown) {
  const values = Array.isArray(raw)
    ? raw.filter((item): item is string => typeof item === 'string')
    : [];
  const items = field === 'aliases' ? values.map((value) => value.trim()).filter(Boolean) : values;
  // HA preserves entity alias order but stores other registry lists as sets.
  return kind === 'entity' && field === 'aliases' ? items : [...new Set(items)].sort();
}

const fileForm = (kind: RegistryKind, record: RawRecord): Record<string, unknown> =>
  compact(
    Object.fromEntries(
      fieldDefs[kind].map((field): [string, unknown] => {
        const raw = record[field.ha];
        switch (field.type) {
          case 'text':
          case 'entity':
            return [field.file, text(raw)];
          case 'int':
            return [field.file, typeof raw === 'number' ? raw : undefined];
          case 'list':
            return [field.file, registryList(kind, field.file, raw)];
          case 'flag':
            return [field.file, ownRestriction(raw)];
        }
      })
    )
  ) as Record<string, unknown>;

/** The form with every field, also the unset ones, which mean the same when left out. */
const completeForm = (kind: RegistryKind, form: Record<string, unknown>) =>
  Object.fromEntries(
    fieldDefs[kind].map(({ file, type: fieldType }) => [
      file,
      form[file] ?? (fieldType === 'flag' ? false : fieldType === 'list' ? [] : null)
    ])
  );

/** The file fields a user gave a value. HA cannot tell a device area a user chose from a suggested one. */
const setFields = (kind: RegistryKind, record: RawRecord) =>
  Object.entries(fileForm(kind, record))
    .filter(([, value]) => value !== 'integration' && (!Array.isArray(value) || value.length > 0))
    .map(([field]) => field);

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
const entityRecordsById = type({ '[string]': entityExtended.or('null') });

/** Unlike the registry list, these entries hold aliases. Unknown IDs give undefined. */
export async function entityRecords(
  session: HaSession,
  ids: readonly string[]
): Promise<(RawRecord | undefined)[]> {
  const command = 'config/entity_registry/get_entries';
  const answer = await session.send(command, { entity_ids: ids });
  const entries = parseResult(entityRecordsById, answer, command);
  return ids.map((id) => entries[id] ?? undefined);
}

interface RegistryWrite {
  readonly params: Record<string, unknown>;
  readonly newEntityId?: string;
}

/** Validates a file value against its field type and gives the HA param value. */
const paramValue = (field: FieldDef, value: unknown, source: string): unknown => {
  if (value === null) return field.type === 'list' ? [] : null;
  switch (field.type) {
    case 'text':
    case 'entity':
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
    case 'flag':
      if (value === false) return null;
      if (value === true) return 'user';
      if (value === 'integration') return value;
      break;
  }
  const expected =
    field.type === 'list'
      ? 'a list of strings'
      : field.type === 'int'
        ? 'an integer'
        : field.type === 'flag'
          ? 'true, false or integration'
          : 'a string or null';
  throw new UsageError(`${source}: field "${field.file}" must be ${expected}`);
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
    if (field.type === 'entity' && typeof value === 'string') {
      refs.push({ path: field.file, kind: 'entity', id: value });
    }
    if (field.ha === 'area_id' && typeof value === 'string') {
      refs.push({ path: field.file, kind: 'area', id: value });
    }
    if (field.ha === 'labels' && Array.isArray(value)) {
      value.forEach((id, index) => {
        if (typeof id === 'string')
          refs.push({ path: `${field.file}[${index}]`, kind: 'label', id });
      });
    }
  }
  return refs;
}

export const entityIdPattern = /^[a-z0-9_]+\.[a-z0-9_]+$/;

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
  const params = Object.fromEntries(
    fields.map((field) => [field.ha, paramValue(field, file[field.file] ?? null, 'the file')])
  );
  const form = fileForm(kind, params);
  let newEntityId: string | undefined;
  for (const field of fields) {
    if (!live.absent && isDeepStrictEqual(live.form[field.file], form[field.file])) {
      delete params[field.ha];
      continue;
    }
    const param = params[field.ha];
    const raw = live.absent ? undefined : live.raw[field.ha];
    if (!live.absent && form[field.file] === 'integration')
      throw new ConflictError(
        `${kind} "${id}" is not ${field.file} by its integration, and Home Assistant cannot restore that`,
        `Use ${field.file}: true instead.`
      );
    // A null alias represents HA's computed name, not an editable string.
    if (
      field.file === 'aliases' &&
      Array.isArray(raw) &&
      raw.includes(null) &&
      Array.isArray(param)
    ) {
      params[field.ha] = param.toSpliced(raw.indexOf(null), 0, null);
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
  if (creatable(kind) && (typeof form['name'] !== 'string' || !form['name'].trim())) {
    throw new UsageError(`${kind} requires "name" in the file`);
  }
  return {
    form,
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

const creatable = (kind: RegistryKind): kind is NamedRegistry =>
  kind !== 'entity' && kind !== 'device';

/** Records of other registries that lose the deleted record. */
const dependents: Record<
  NamedRegistry,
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

function flagHelp(kind: RegistryKind) {
  const flags = fieldDefs[kind].filter((field) => field.type === 'flag').map(({ file }) => file);
  if (!flags.length) return '';
  return ` ${flags.join(' and ')}: false is the default, true is a user's choice and integration means the integration chose it. Leaving one out means false, so it also enables or shows what the integration disabled or hid. HA cannot return an item to its integration's choice.`;
}

export function registryEditHelp(kind: RegistryKind) {
  const fields = `Editable fields: ${fieldNames(kind)}. Omitted fields are cleared, just like null for optional fields.`;
  if (creatable(kind)) {
    const sensors =
      kind === 'area'
        ? ' temperatureEntity and humidityEntity name the sensors HA shows for the area. They need a state and must measure the right thing, or HA refuses them.'
        : '';
    return `${fields} A nonempty name is required even on update. Use the ID assigned by Home Assistant in the result.${sensors}`;
  }
  const own =
    kind === 'entity'
      ? ' Use entityId to rename the entity. Only orphaned entries can be deleted.'
      : ' Devices must already exist and cannot be deleted here.';
  return `${fields}${own}

${flagHelp(kind).trim()} An item can stay off with disabled: false because its ${kind === 'entity' ? 'device or ' : ''}config entry is disabled; disabled in hactl get ${kind} <id> tells which.

After enabling an item, HA reloads its integration about 30 seconds later, once for several changes. Until then an enabled entity is unavailable, and the reload briefly affects the integration's other entities. restartRequired: true means HA needs a restart instead.`;
}

function liveRecord(
  kind: RegistryKind,
  record: RawRecord | undefined
): LiveRead<Record<string, unknown>, RawRecord> {
  if (record === undefined) return { absent: true };
  const form = fileForm(kind, record);
  return { absent: false, form, hash: configHash(form), raw: record };
}

export const registryWrite = (
  kind: RegistryKind
): WriteMethods<Record<string, unknown>, RawRecord, RegistryWrite, Record<string, unknown>> => ({
  canCreate: creatable(kind),
  exported: (form) => completeForm(kind, form),
  checksReferences: kind !== 'floor' && kind !== 'label',
  canDelete: kind !== 'device',
  ...(creatable(kind) && {
    deleteHelp:
      'Preview includes affected registry records that lose this assignment. Those records are not deleted.'
  }),

  checkId(id) {
    if (kind === 'entity' && !entityIdPattern.test(id)) {
      throw new UsageError(`"${id}" is not an entity ID in <domain>.<id> form`);
    }
  },

  async read({ session, read }, id) {
    const [record] =
      kind === 'entity'
        ? await entityRecords(session, [id])
        : (await listOf(read, kind)).filter((item) => item[idField(kind)] === id);
    return liveRecord(kind, record);
  },

  ...(kind === 'entity' && {
    async readMany({ session }, ids) {
      return (await entityRecords(session, ids)).map((record) => liveRecord(kind, record));
    }
  }),

  async prepare(id, input, live) {
    return prepareRegistry(kind, id, input, live);
  },

  async check({ read }, id, operation, live, desired) {
    if (operation === 'delete' && kind === 'entity') {
      await checkEntityDelete(read, id, live);
      return;
    }
    if (operation === 'create' && desired !== undefined) {
      const name = desired.form['name'];
      const records = await listOf(read, kind);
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
          `the name "${String(name)}" is already used by ${kind} "${String(clash[idField(kind)])}"`
        );
      }
      return;
    }
    if (operation === 'update' && kind === 'entity' && desired !== undefined) {
      const { newEntityId } = desired.write;
      if (newEntityId !== undefined) {
        await checkEntityRename(read, id, newEntityId, live);
      }
    }
  },

  async diff({ session, read }, id, live, desired) {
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
      const lists = await Promise.all(kinds.map((dependent) => listOf(read, dependent)));
      for (const [index, dependent] of kinds.entries()) {
        const ids = lists[index]!.filter((record) => matches(record, id))
          .map((record) => String(record[idField(dependent)]))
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
      const params = { [idField(kind)]: id };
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
      return { id: String(created[idField(kind)]) };
    }
    const params = { ...write.params };
    if (write.newEntityId !== undefined) {
      params['new_entity_id'] = write.newEntityId;
    }
    const idKey = `${kind}_id`;
    const result = await session.send(`config/${kind}_registry/update`, {
      [idKey]: id,
      ...params
    });
    return {
      ...(write.newEntityId !== undefined && { id: write.newEntityId }),
      // HA reloads the integration of an enabled entity by itself where it can.
      ...(isObject(result) &&
        result['require_restart'] === true && { extras: { restartRequired: true } })
    };
  }
});

/** The orphan rule: only a restored, unprovided or plain-state-less entity may be deleted. */
async function checkEntityDelete(
  read: HaReader,
  id: string,
  live: LiveRead<Record<string, unknown>, RawRecord>
): Promise<void> {
  const record = live.absent ? undefined : live.raw;
  const states = await read('states');
  const liveState = states.find((state) => state['entity_id'] === id);
  let orphan = liveState !== undefined && liveState['attributes']['restored'] === true;
  let uncertain = false;
  if (liveState === undefined && record !== undefined) {
    const configEntryId = record['config_entry_id'];
    if (typeof configEntryId === 'string' && configEntryId !== '') {
      const entries = await read('configEntries');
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
  read: HaReader,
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
  const [entities, states] = await Promise.all([listOf(read, 'entity'), read('states')]);
  if (entities.some((e) => e['entity_id'] === newEntityId && e['id'] !== record?.['id'])) {
    throw check('is already registered to another entity');
  }
  if (states.some((state) => state['entity_id'] === newEntityId)) {
    throw check('is already used by a live state');
  }
}
