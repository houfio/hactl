import { type } from 'arktype';
import { configHash, formDiff } from '../apply/store.ts';
import type { LiveRead } from '../apply/types.ts';
import { ConflictError, HaError, UsageError, NotFoundError } from '../core/errors.ts';
import { filterFlag, filterSearch, searchFlag, type ListFlags } from '../core/list.ts';
import { byId, compact, isObject, text } from '../core/util.ts';
import { parseResult } from '../ha/http.ts';
import { entityRegistry, states } from '../ha/schemas.ts';
import type { HaSession } from '../ha/websocket.ts';
import { defineKind, type GetEnv, type WriteMethods } from './kind.ts';

const helperDomains = [
  'input_boolean',
  'input_button',
  'input_datetime',
  'input_number',
  'input_select',
  'input_text',
  'counter',
  'timer',
  'schedule'
] as const;

type HelperDomain = (typeof helperDomains)[number];

const helperIdPattern = /^[a-z0-9]+(_[a-z0-9]+)*$/;

interface HelperTarget {
  readonly domain: HelperDomain;
  readonly itemId: string;
}

const parseHelperId = (id: string): HelperTarget | undefined => {
  const dot = id.indexOf('.');
  if (dot <= 0) return undefined;
  const domain = id.slice(0, dot);
  const itemId = id.slice(dot + 1);
  if (!(helperDomains as readonly string[]).includes(domain)) return undefined;
  if (!helperIdPattern.test(itemId)) return undefined;
  return { domain: domain as HelperDomain, itemId };
};

const itemList = type({ id: 'string', '[string]': 'unknown' }).array();
const createdItem = type({ id: 'string' });

const scheduleDays = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday'
] as const;

const pad2 = (value: number): string => String(value).padStart(2, '0');

const parseClock = (value: unknown): { h: number; m: number; s: number } | undefined => {
  if (typeof value === 'string') {
    const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value);
    if (match === null) return undefined;
    return {
      h: Number(match[1]),
      m: Number(match[2]),
      s: Number(match[3] ?? 0)
    };
  }
  if (isObject(value) && typeof value['hour'] === 'number') {
    return {
      h: value['hour'] as number,
      m: typeof value['minute'] === 'number' ? (value['minute'] as number) : 0,
      s: typeof value['second'] === 'number' ? (value['second'] as number) : 0
    };
  }
  return undefined;
};

// `to: 24:00` stores as "24:00:00"; other times serialize as HH:MM:SS.
const timeString = (value: unknown): unknown => {
  const parsed = parseClock(value);
  return parsed === undefined ? value : `${pad2(parsed.h)}:${pad2(parsed.m)}:${pad2(parsed.s)}`;
};

// cv.time_period accepts seconds, "H:MM(:SS)" or a {days,...} dict; storage
// serializes the timedelta as "H:MM:SS" with unbounded hours.
const durationString = (value: unknown): unknown => {
  let seconds: number | undefined;
  if (typeof value === 'number') {
    seconds = value;
  } else if (typeof value === 'string' && /^\d+(\.\d+)?$/.test(value)) {
    seconds = Number(value);
  } else if (typeof value === 'string') {
    const match = /^(\d+):(\d{1,2})(?::(\d{1,2}))?$/.exec(value);
    if (match !== null) {
      seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] ?? 0);
    }
  } else if (isObject(value)) {
    seconds =
      (typeof value['days'] === 'number' ? (value['days'] as number) * 86400 : 0) +
      (typeof value['hours'] === 'number' ? (value['hours'] as number) * 3600 : 0) +
      (typeof value['minutes'] === 'number' ? (value['minutes'] as number) * 60 : 0) +
      (typeof value['seconds'] === 'number' ? (value['seconds'] as number) : 0) +
      (typeof value['milliseconds'] === 'number' ? (value['milliseconds'] as number) / 1000 : 0);
  }
  if (seconds === undefined) return value;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds - h * 3600) / 60);
  const s = seconds - h * 3600 - m * 60;
  const fraction = Number.isInteger(s) ? '' : s.toFixed(6).slice(1);
  return `${h}:${pad2(m)}:${pad2(Math.floor(s))}${fraction}`;
};

const coerceNumber = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value))
    ? Number(value)
    : value;

// cv.boolean accepts on/off, yes/no, enable/disable, 1/0 besides true/false.
const coerceBoolean = (value: unknown): unknown => {
  if (value === 'on' || value === 'true' || value === 'yes' || value === 'enable' || value === 1) {
    return true;
  }
  if (
    value === 'off' ||
    value === 'false' ||
    value === 'no' ||
    value === 'disable' ||
    value === 0
  ) {
    return false;
  }
  return value;
};

type Fields = Readonly<Record<string, unknown>>;

const normalizeRange = (range: unknown): unknown =>
  isObject(range)
    ? { ...range, from: timeString(range['from']), to: timeString(range['to']) }
    : range;

const rangeFrom = (range: unknown): string =>
  isObject(range) && typeof range['from'] === 'string' ? range['from'] : '';

/** Fills HA's storage defaults and formats so a desired body hashes like the stored item. */
const normalizers: Record<HelperDomain, (body: Fields) => Record<string, unknown>> = {
  input_boolean: (body) => ({
    ...body,
    ...(body['initial'] !== undefined && {
      initial: coerceBoolean(body['initial'])
    })
  }),
  input_button: (body) => ({ ...body }),
  input_datetime: (body) => ({
    ...body,
    has_date: coerceBoolean(body['has_date'] ?? false),
    has_time: coerceBoolean(body['has_time'] ?? false)
  }),
  input_number: (body) => ({
    mode: 'slider',
    ...body,
    step: coerceNumber(body['step'] ?? 1),
    ...(body['min'] !== undefined && { min: coerceNumber(body['min']) }),
    ...(body['max'] !== undefined && { max: coerceNumber(body['max']) }),
    ...(body['initial'] !== undefined && {
      initial: coerceNumber(body['initial'])
    })
  }),
  input_select: (body) => ({
    ...body,
    ...(body['options'] !== undefined &&
      !Array.isArray(body['options']) && { options: [body['options']] })
  }),
  input_text: (body) => ({
    ...body,
    min: coerceNumber(body['min'] ?? 0),
    max: coerceNumber(body['max'] ?? 100),
    mode: body['mode'] ?? 'text'
  }),
  counter: (body) => ({
    ...body,
    initial: coerceNumber(body['initial'] ?? 0),
    maximum: body['maximum'] === undefined ? null : coerceNumber(body['maximum']),
    minimum: body['minimum'] === undefined ? null : coerceNumber(body['minimum']),
    restore: coerceBoolean(body['restore'] ?? true),
    step: coerceNumber(body['step'] ?? 1)
  }),
  timer: (body) => ({
    ...body,
    duration: durationString(body['duration'] ?? 0),
    restore: coerceBoolean(body['restore'] ?? false)
  }),
  schedule: (body) => {
    const normalized: Record<string, unknown> = { ...body };
    for (const day of scheduleDays) {
      const ranges = normalized[day];
      normalized[day] = Array.isArray(ranges)
        ? ranges
            .map((range) => normalizeRange(range))
            .sort((a, b) => rangeFrom(a).localeCompare(rangeFrom(b)))
        : [];
    }
    return normalized;
  }
};

/** The settings as HA will store them; a missing name means the id, as HA requires one. */
const normalizeHelper = (
  domain: HelperDomain,
  itemId: string,
  body: Fields
): Record<string, unknown> => normalizers[domain]({ name: itemId, ...body });

interface HelperFlags extends ListFlags {
  readonly domain?: string;
  readonly search?: string;
}

interface HelperSummary {
  readonly id: string;
  readonly domain: string;
  readonly entities: string[];
  readonly name?: string;
  readonly source: 'storage' | 'yaml' | 'config_entry' | 'entity';
  readonly hash?: string;
}

async function storedItems(session: HaSession, domain: HelperDomain) {
  const command = `${domain}/list`;
  return parseResult(itemList, await session.send(command), command);
}

const helperSearch = (row: HelperSummary) => ({ id: row.id, name: row.name, texts: row.entities });

async function listHelpers(
  { session, read }: GetEnv,
  flags: HelperFlags
): Promise<HelperSummary[]> {
  const [registry, current, entries, manifests, sources, collections] = await Promise.all([
    read('entityRegistry'),
    read('states'),
    read('helperEntries'),
    read('manifests'),
    read('entitySources'),
    Promise.all(
      helperDomains.map(async (domain) => ({ domain, items: await storedItems(session, domain) }))
    )
  ]);
  const domains = new Set(
    manifests.filter((m) => m.integration_type === 'helper').map((m) => m.domain)
  );
  const byEntity = new Map(registry.map((r) => [r.entity_id, r]));
  const byUnique = new Map<string, string>();
  const owned = new Map<string, Set<string>>();
  for (const r of registry) {
    if (r.config_entry_id) {
      const ids = owned.get(r.config_entry_id) ?? new Set<string>();
      ids.add(r.entity_id);
      owned.set(r.config_entry_id, ids);
    } else if (r.platform && r.unique_id) {
      byUnique.set(`${r.platform}.${r.unique_id}`, r.entity_id);
    }
  }
  const rows: HelperSummary[] = entries.map((entry) =>
    compact({
      id: `${entry.domain}.${entry.entry_id}`,
      domain: entry.domain,
      name: entry.title,
      source: 'config_entry' as const,
      entities: [...(owned.get(entry.entry_id) ?? [])].sort(),
      configEntry: entry.entry_id,
      state: entry.state,
      supportsOptions: entry.supports_options ?? undefined
    })
  );
  const claimed = new Set<string>();
  for (const { domain, items } of collections) {
    for (const { id: itemId, ...settings } of items) {
      const id = `${domain}.${itemId}`;
      const entity = byUnique.get(id) ?? id;
      claimed.add(entity);
      rows.push(
        compact({
          id,
          domain,
          name: text(settings['name']),
          source: 'storage' as const,
          entities: [entity],
          hash: configHash(settings)
        })
      );
    }
  }
  for (const state of current) {
    const entity = state.entity_id;
    const r = byEntity.get(entity);
    if (r?.config_entry_id || claimed.has(entity) || state.attributes['restored'] === true)
      continue;
    const domain = r?.platform ?? sources[entity]?.domain;
    if (!domain) continue;
    const key = r?.platform && r.unique_id ? `${r.platform}.${r.unique_id}` : undefined;
    const yamlId = key && parseHelperId(key) ? key : undefined;
    if (!yamlId && !domains.has(domain)) continue;
    rows.push(
      compact({
        id: yamlId ?? `entity:${entity}`,
        domain,
        entities: [entity],
        source: yamlId ? ('yaml' as const) : ('entity' as const),
        name: r?.name ?? r?.original_name ?? text(state.attributes['friendly_name'])
      })
    );
  }
  return filterSearch(
    rows.filter((row) => flags.domain === undefined || flags.domain === row.domain),
    flags.search,
    helperSearch
  ).sort(byId);
}

/** A removed helper's registry entry survives as a restored:true placeholder; only a live state is a helper. */
async function liveEntities(session: HaSession): Promise<ReadonlySet<string>> {
  const current = parseResult(states, await session.send('get_states'), 'get_states');
  return new Set(
    current.filter((state) => state.attributes['restored'] !== true).map((state) => state.entity_id)
  );
}

/** YAML helpers register the same unique_id, so the registry finds them too. */
async function helperRegistryEntry(session: HaSession, target: HelperTarget) {
  const registry = parseResult(
    entityRegistry,
    await session.send('config/entity_registry/list'),
    'config/entity_registry/list'
  );
  return registry.find(
    (entry) => entry.platform === target.domain && entry.unique_id === target.itemId
  );
}

interface HelperLive {
  readonly itemId: string;
  readonly name?: string | undefined;
  /** The entity the helper owns; also the id a delete removes. */
  readonly entity: string;
}

async function readHelper(
  session: HaSession,
  target: HelperTarget
): Promise<LiveRead<Fields, HelperLive>> {
  const items = await storedItems(session, target.domain);
  const item = items.find((entry) => entry.id === target.itemId);
  const registered = await helperRegistryEntry(session, target);
  if (item === undefined) {
    if (registered !== undefined && (await liveEntities(session)).has(registered.entity_id)) {
      return {
        absent: false,
        form: {},
        hash: '',
        readOnly: 'defined in YAML (edit the owning YAML file)',
        raw: {
          itemId: target.itemId,
          entity: registered.entity_id,
          name: registered.name ?? registered.original_name ?? undefined
        }
      };
    }
    return { absent: true };
  }
  const { id: _id, ...data } = item;
  return {
    absent: false,
    form: data,
    hash: configHash(data),
    raw: {
      itemId: item.id,
      entity: registered?.entity_id ?? `${target.domain}.${target.itemId}`
    }
  };
}

function storageTarget(id: string): HelperTarget {
  const target = parseHelperId(id);
  if (target !== undefined) return target;
  if (id.startsWith('entity:')) {
    throw new ConflictError(
      `helper "${id}" has no editable storage ID`,
      `Inspect it with hactl get entity ${id.slice(7)}.`
    );
  }
  // HA assigns ULIDs to entries; older installations also have UUID hex IDs.
  const entry = /^[a-z0-9_]+\.([0-9A-Z]{26}|[0-9a-f]{32})$/i.exec(id)?.[1];
  if (entry)
    throw new ConflictError(
      `helper "${id}" is managed by a config entry`,
      `Inspect it with hactl get integration ${entry}. Edit its options in Home Assistant.`
    );
  const domain = id.split('.')[0];
  if (!(helperDomains as readonly string[]).includes(domain ?? '')) {
    throw new UsageError(
      `"${id}" is not a helper id: use <domain>.<id> with domain one of ${helperDomains.join(', ')}`
    );
  }
  throw new UsageError(
    `"${id}" is not a helper id: the part after "." must match ${helperIdPattern.source}`
  );
}

const helperWrite: WriteMethods<Fields, HelperLive, Fields, Fields> = {
  canCreate: true,
  canDelete: true,
  checkId: storageTarget,

  async read({ session }, id) {
    return readHelper(session, storageTarget(id));
  },

  async prepare(id, input) {
    const target = storageTarget(id);
    const settings = normalizeHelper(target.domain, target.itemId, input);
    return { form: settings, write: settings, refs: [] };
  },

  async check({ session }, id, operation) {
    if (operation !== 'create') {
      return;
    }
    const target = storageTarget(id);
    const registered = await helperRegistryEntry(session, target);
    if (registered !== undefined && (await liveEntities(session)).has(registered.entity_id)) {
      throw new ConflictError(
        `${registered.entity_id} already exists and does not belong to a stored helper`,
        'Choose another id, or remove the YAML definition.'
      );
    }
  },

  async diff(_env, _id, live, desired) {
    const paths = formDiff(live.absent ? {} : live.form, desired?.form ?? {});
    if (desired === undefined && !live.absent) {
      return { diff: paths, removes: live.raw.entity };
    }
    return { diff: paths };
  },

  async write({ session }, id, desired, live) {
    const target = storageTarget(id);
    if (desired === undefined) {
      // planApply only plans deletes of present items.
      if (live.absent) {
        throw new HaError(`helper "${id}" does not exist`);
      }
      const { itemId } = live.raw;
      await session.send(`${target.domain}/delete`, { [`${target.domain}_id`]: itemId });
      return {};
    }
    const body = desired.write;
    if (!live.absent) {
      const { itemId } = live.raw;
      await session.send(`${target.domain}/update`, {
        [`${target.domain}_id`]: itemId,
        ...body,
        name: body['name'] ?? target.itemId
      });
      return {};
    }
    // name drives HA's id generation: send the requested id, fix the real name in update.
    const created = parseResult(
      createdItem,
      await session.send(`${target.domain}/create`, {
        ...body,
        name: target.itemId
      }),
      `${target.domain}/create`
    );
    if (created.id !== target.itemId) {
      const live2 = await readHelper(session, {
        domain: target.domain,
        itemId: created.id
      });
      const hash = live2.absent ? '<hash>' : live2.hash;
      throw new HaError(
        `Home Assistant created "${created.id}" instead of "${id}"`,
        `Remove it with \`hactl delete helper ${target.domain}.${created.id} --if-hash ${hash}\`.`
      );
    }
    if (body['name'] !== undefined && body['name'] !== target.itemId) {
      try {
        await session.send(`${target.domain}/update`, {
          [`${target.domain}_id`]: created.id,
          ...body
        });
      } catch (error) {
        const detail = error instanceof Error ? `: ${error.message}` : '';
        throw new HaError(
          `created helper "${id}", but the follow-up update failed${detail}`,
          'Re-running the same apply completes it.'
        );
      }
    }
    return {};
  }
};

export const helper = defineKind({
  name: 'helper',
  async removedTargets(id: string, read: GetEnv['read']) {
    const { domain, itemId } = storageTarget(id);
    const entries = (await read('entityRegistry')).filter(
      (row) => row.platform === domain && row.unique_id === itemId
    );
    const entity = entries.length === 1 ? entries[0]?.entity_id : undefined;
    return { targets: entity ? [{ kind: 'entity', id: entity }] : [], complete: !!entity };
  },
  search: async (env: GetEnv) => (await listHelpers(env, {})).map(helperSearch),
  brief: 'writes: storage only',
  get: {
    brief: 'List helpers or inspect one by its exact ID',
    help: `Returns a JSON array sorted by id: { id, domain, name (when known), source, entities }. Inspect a listed id exactly as printed. A missing ID fails with not_found. Pass any ID in entities to hactl get entity <entity-id>.

--domain matches the integration domain, not the entity prefix. --search matches every word across ID, name and entity IDs, ignoring case. Filters combine before --limit or --count ({"count": n}). Use filters only on lists; choose either limit or count.

source describes how to manage the helper:

storage: <domain>.<id> stays stable across entity renames. Only these helpers add hash (SHA-256 of canonical settings) and config on detail. Use --config to export, then hactl apply helper --help. Only storage supports apply helper, delete helper and sync.

config_entry: <domain>.<entry-id> represents one entry, even with disabled or no entities. Detail adds configEntry, state and supportsOptions when available. Pass configEntry to hactl get integration <entry-id> or hactl related integration <entry-id>. For native configuration see hactl flow available. If supportsOptions, use hactl flow options <entry-id> with configEntry, not the helper or entity ID.

yaml: <domain>.<id> identifies a known YAML definition. Edit its YAML file.

entity: entity:<entity-id> is a lookup by current entity ID, not a configuration key. The owning file is unknown.

The inventory needs access to helper collections. A failed required read fails the command rather than returning a partial list.`,
    examples: [
      'hactl get helper',
      'hactl get helper --domain template --search "solar power"',
      'hactl get helper input_number.target_temp'
    ],
    idBrief: 'Exact ID from hactl get helper',
    flags: {
      domain: filterFlag('Exact helper integration domain', 'domain'),
      search: searchFlag('helper ID, name and entity IDs')
    },
    check(flags: HelperFlags, id) {
      if (id !== undefined && (flags.domain !== undefined || flags.search !== undefined))
        throw new UsageError('--domain and --search apply to a list, not to an ID');
    },
    list: listHelpers,
    summary: ['id', 'domain', 'name', 'source', 'entities', 'hash'],
    one: async (env, id) => {
      const target = parseHelperId(id);
      if (!target) return undefined;
      const live = await readHelper(env.session, target);
      if (live.absent) throw new NotFoundError(`helper "${id}" does not exist`);
      const summary = { id, domain: target.domain, entities: [live.raw.entity] };
      return live.readOnly
        ? compact({ ...summary, source: 'yaml', name: live.raw.name })
        : compact({
            ...summary,
            source: 'storage',
            name: text(live.form['name']),
            hash: live.hash,
            config: live.form
          });
    }
  },
  write: {
    order: 3,
    exampleId: 'input_boolean.guest',
    deleteHelp:
      'Use the storage helper ID, not a renamed entity ID. Other sources are read-only here.',
    help: `Use a storage <domain>.<id> (${helperDomains.join(', ')}). Supply its stored settings without id, as returned in config. Other sources are read-only here.`,
    input: { type: 'file', example: 'name: Guest' },
    ...helperWrite
  },
  sync: {
    folder: 'helpers',
    inventory: async (env: GetEnv) =>
      (await listHelpers(env, {})).filter((item) => item.source === 'storage'),
    representation:
      'Storage helpers only. Use their settings as YAML without id and the helper ID, not its runtime entity.',
    order: 3,
    item: '<domain>.<id>',
    async provides(id, read) {
      const target = parseHelperId(id);
      if (!target) return [];
      const entry = (await read('entityRegistry')).find(
        (row) => row.platform === target.domain && row.unique_id === target.itemId
      );
      return [{ kind: 'entity', id: entry?.entity_id ?? id }];
    },
    createsEntities: true
  }
});
