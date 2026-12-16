import { type } from 'arktype';
import { configHash, formDiff } from '../apply/store.ts';
import type { LiveRead } from '../apply/types.ts';
import { ConflictError, HaError, UsageError, NotFoundError } from '../core/errors.ts';
import { compact } from '../core/util.ts';
import { isObject } from '../core/util.ts';
import { parseResult } from '../ha/http.ts';
import { entityRegistry, states } from '../ha/schemas.ts';
import type { HaSession } from '../ha/websocket.ts';
import { defineKind, type WriteMethods } from './kind.ts';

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

interface HelperEntry {
  readonly id: string;
  readonly entity: string;
  readonly name?: string | undefined;
  readonly hash?: string | undefined;
  readonly settings?: Fields | undefined;
  readonly yaml: boolean;
}

/** Storage items plus registry entries: YAML-defined helpers only appear in the registry. */
async function listHelpers(session: HaSession): Promise<HelperEntry[]> {
  const [registry, live] = await Promise.all([
    session
      .send('config/entity_registry/list')
      .then((data) => parseResult(entityRegistry, data, 'config/entity_registry/list')),
    liveEntities(session)
  ]);
  const byUnique = new Map(
    registry
      .filter((entry) => entry.platform !== undefined && entry.unique_id !== undefined)
      .map((entry) => [`${entry.platform}.${entry.unique_id}`, entry] as const)
  );
  const storageIds = new Set<string>();
  const entries: HelperEntry[] = [];
  /* eslint-disable no-await-in-loop -- Sequential per-domain lists; stop at the first refusal. */
  for (const domain of helperDomains) {
    const items = parseResult(itemList, await session.send(`${domain}/list`), `${domain}/list`);
    for (const item of items) {
      const key = `${domain}.${item.id}` as const;
      storageIds.add(key);
      const { id: _id, ...settings } = item;
      entries.push({
        id: key,
        entity: byUnique.get(key)?.entity_id ?? key,
        name: typeof item['name'] === 'string' ? item['name'] : undefined,
        hash: configHash(settings),
        settings,
        yaml: false
      });
    }
  }
  /* eslint-enable no-await-in-loop */
  for (const entry of registry) {
    if (
      entry.platform !== undefined &&
      entry.unique_id !== undefined &&
      (helperDomains as readonly string[]).includes(entry.platform) &&
      !storageIds.has(`${entry.platform}.${entry.unique_id}`) &&
      live.has(entry.entity_id)
    ) {
      const key = `${entry.platform}.${entry.unique_id}`;
      entries.push({
        id: key,
        entity: entry.entity_id,
        name: entry.name ?? entry.original_name ?? undefined,
        yaml: true
      });
    }
  }
  return entries.sort((a, b) => a.id.localeCompare(b.id));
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
  /** The entity the helper owns; also the id a delete removes. */
  readonly entity: string;
}

async function readHelper(
  session: HaSession,
  target: HelperTarget
): Promise<LiveRead<Fields, HelperLive>> {
  const items = parseResult(
    itemList,
    await session.send(`${target.domain}/list`),
    `${target.domain}/list`
  );
  const item = items.find((entry) => entry.id === target.itemId);
  const registered = await helperRegistryEntry(session, target);
  if (item === undefined) {
    if (registered !== undefined && (await liveEntities(session)).has(registered.entity_id)) {
      return {
        absent: false,
        form: {},
        hash: '',
        readOnly: 'defined in YAML',
        raw: { itemId: target.itemId, entity: registered.entity_id }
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

const helperWrite: WriteMethods<Fields, HelperLive, Fields, Fields> = {
  canCreate: true,
  canDelete: true,

  checkId(id) {
    const target = parseHelperId(id);
    if (target !== undefined) return;
    const domain = id.split('.')[0];
    if (!(helperDomains as readonly string[]).includes(domain ?? '')) {
      throw new UsageError(
        `"${id}" is not a helper id: use <domain>.<id> with domain one of ${helperDomains.join(', ')}`
      );
    }
    throw new UsageError(
      `"${id}" is not a helper id: the part after "." must match ${helperIdPattern.source}`
    );
  },

  async read({ session }, id) {
    return readHelper(session, parseHelperId(id)!);
  },

  async prepare(id, input) {
    const target = parseHelperId(id)!;
    const settings = normalizeHelper(target.domain, target.itemId, input);
    return { form: settings, write: settings, refs: [] };
  },

  async check({ session }, id, operation) {
    if (operation !== 'create') {
      return;
    }
    const target = parseHelperId(id)!;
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
    const target = parseHelperId(id)!;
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
  plural: 'helpers',
  brief: 'UI-created only',
  get: {
    brief: 'List helpers, or show one UI-created helper',
    help: `Without an id, prints a JSON array of helpers of the domains ${helperDomains.join(
      ', '
    )}, sorted by "id" (<domain>.<id>): { "id", "entity", "name", "hash" }. "hash" is the
SHA-256 of the stored settings' canonical JSON; YAML-defined helpers appear without
"hash" and cannot be written with \`hactl apply helper\`. "entity" is the entity
Home Assistant attaches to the helper.

--limit caps the sorted list. --count prints {"count": n}. Neither works with an id,
and they cannot be combined.

With <domain>.<id>, prints { "id", "entity", "hash", "config" } for a UI-created
helper: "config" is the stored settings object without "id". A missing or
YAML-defined id fails with not_found.

Pass "hash" as --if-hash <sha256> to \`hactl apply helper <domain>.<id>\`.

Review the output before sharing it.`,
    examples: [`hactl get helpers`, `hactl get helpers input_number.target_temp`],
    idBrief: 'Helper ID in <domain>.<id> form',
    list: async (env) =>
      (await listHelpers(env.session)).map((entry) =>
        compact({
          id: entry.id,
          entity: entry.entity,
          name: entry.name,
          hash: entry.yaml ? undefined : entry.hash
        })
      ),
    summary: ['id', 'entity', 'name', 'hash'],
    one: async (env, id) => {
      if (parseHelperId(id) !== undefined) {
        const live = await helperWrite.read(env, id);
        if (!live.absent) {
          return compact({ id, entity: live.raw.entity, hash: live.hash, config: live.form });
        }
      }
      throw new NotFoundError(`helper "${id}" does not exist`);
    }
  },
  write: {
    order: 3,
    exampleId: 'input_boolean.guest',
    deleteHelp:
      'Use the UI-created helper ID, not a renamed entity ID. YAML-defined helpers are read-only.',
    help: `Use a UI-created <domain>.<id> (${helperDomains.join(', ')}). Supply its stored settings without id, as returned in config. YAML-defined helpers are read-only.`,
    input: { type: 'file', example: 'name: Guest' },
    ...helperWrite
  },
  sync: {
    folder: 'helpers',
    representation:
      'Stored settings of a UI-created helper as YAML without id. Use the helper id, not its runtime entity.',
    order: 3,
    item: '<domain>.<id>',
    provides: (id) => [{ kind: 'entity', id }],
    createsEntities: true
  }
});
