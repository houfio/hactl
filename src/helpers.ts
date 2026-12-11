import { type } from 'arktype';
import type { ActiveContext } from './active.ts';
import type { KindAdapter } from './apply.ts';
import { configHash } from './config-store.ts';
import {
  AdminRequiredError,
  ConflictError,
  HaCommandError,
  HaError,
  UsageError
} from './errors.ts';
import { parseResult } from './ha.ts';
import { entityRegistry, states } from './resources.ts';
import {
  partialWrite,
  type ItemInspection,
  type StorageAdapter,
  type StoredItem
} from './storage-items.ts';
import { isObject } from './util.ts';
import type { HaSession } from './ws.ts';

export const helperDomains = [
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

export type HelperDomain = (typeof helperDomains)[number];

export const helperIdPattern = /^[a-z0-9]+(_[a-z0-9]+)*$/;

export interface HelperTarget {
  readonly domain: HelperDomain;
  readonly itemId: string;
}

export const parseHelperId = (id: string): HelperTarget | undefined => {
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
export const normalizeHelper = (
  domain: HelperDomain,
  itemId: string,
  body: Fields
): Record<string, unknown> => normalizers[domain]({ name: itemId, ...body });

const adminHint = (active: ActiveContext): string =>
  active.source === 'env'
    ? 'Set HACTL_TOKEN to a long-lived access token from a Home Assistant administrator.'
    : `Store an admin token with \`hactl ctx token-set ${active.context.name}\`.`;

/** `list` is not admin-gated; `create`/`update`/`delete` are. */
async function helperSend(
  session: HaSession,
  active: ActiveContext,
  command: string,
  message?: Record<string, unknown>
): Promise<unknown> {
  try {
    return await session.send(command, message);
  } catch (error) {
    if (error instanceof HaCommandError && error.haCode === 'unauthorized') {
      throw new AdminRequiredError(
        `Home Assistant refused ${command}: it needs an admin token`,
        adminHint(active)
      );
    }
    throw error;
  }
}

export interface HelperEntry {
  readonly id: string;
  readonly entity: string;
  readonly name?: string | undefined;
  readonly hash?: string | undefined;
  readonly settings?: Fields | undefined;
  readonly yaml: boolean;
}

/** Storage items plus registry entries: YAML-defined helpers only appear in the registry. */
export async function listHelpers(session: HaSession): Promise<HelperEntry[]> {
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

async function inspectHelper(session: HaSession, target: HelperTarget): Promise<ItemInspection> {
  const items = parseResult(
    itemList,
    await session.send(`${target.domain}/list`),
    `${target.domain}/list`
  );
  const item = items.find((entry) => entry.id === target.itemId);
  if (item === undefined) {
    const registered = await helperRegistryEntry(session, target);
    const yaml =
      registered !== undefined && (await liveEntities(session)).has(registered.entity_id);
    return { absent: !yaml, readOnly: yaml ? 'defined in YAML' : undefined };
  }
  const { id: _id, ...data } = item;
  return {
    absent: false,
    item: { itemId: item.id, data, hash: configHash(data) },
    removes:
      (await helperRegistryEntry(session, target))?.entity_id ?? `${target.domain}.${target.itemId}`
  };
}

export const helperAdapter: StorageAdapter = {
  kind: 'helper',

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

  async inspect(session, id) {
    return inspectHelper(session, parseHelperId(id)!);
  },

  async checkCollision(session, id) {
    const target = parseHelperId(id)!;
    const registered = await helperRegistryEntry(session, target);
    if (registered !== undefined && (await liveEntities(session)).has(registered.entity_id)) {
      throw new ConflictError(
        `${registered.entity_id} already exists and does not belong to a stored helper`,
        'Choose another id, or remove the YAML definition.'
      );
    }
  },

  async create(session, active, id, desired) {
    const target = parseHelperId(id)!;
    const body = desired as Fields;
    // name drives HA's id generation: send the requested id, fix the real name in update.
    const created = parseResult(
      createdItem,
      await helperSend(session, active, `${target.domain}/create`, {
        ...body,
        name: target.itemId
      }),
      `${target.domain}/create`
    );
    if (created.id !== target.itemId) {
      const live = await inspectHelper(session, {
        domain: target.domain,
        itemId: created.id
      });
      throw new HaError(
        `Home Assistant created "${created.id}" instead of "${id}"`,
        `Remove it with \`hactl apply helper ${target.domain}.${created.id} --delete --if-hash ${live.item?.hash ?? '<hash>'}\`.`
      );
    }
    if (body['name'] !== undefined && body['name'] !== target.itemId) {
      try {
        await helperSend(session, active, `${target.domain}/update`, {
          [`${target.domain}_id`]: created.id,
          ...body
        });
      } catch (error) {
        await partialWrite(
          helperAdapter,
          session,
          id,
          'created',
          error as {
            message?: unknown;
          }
        );
      }
    }
  },

  async update(session, active, item, id, desired) {
    const target = parseHelperId(id)!;
    const body = desired as Fields;
    await helperSend(session, active, `${target.domain}/update`, {
      [`${target.domain}_id`]: item.itemId,
      ...body,
      name: body['name'] ?? target.itemId
    });
  },

  async delete(session, active, item, id) {
    const target = parseHelperId(id)!;
    await helperSend(session, active, `${target.domain}/delete`, {
      [`${target.domain}_id`]: item.itemId
    });
  }
};

/** Adapts the storage adapter to the kind-adapter interface `apply` drives. */
export const helperApplyAdapter: KindAdapter = {
  kind: 'helper',
  input: 'file',
  canCreate: true,
  canDelete: true,
  session: 'always',

  checkId: (id) => helperAdapter.checkId(id),

  async readLive({ session }, id) {
    const read = await helperAdapter.inspect(session!, id);
    if (read.absent) {
      return { absent: true };
    }
    if (read.readOnly !== undefined) {
      return { absent: false, form: {}, hash: '', readOnly: read.readOnly };
    }
    const item = read.item!;
    return {
      absent: false,
      form: item.data,
      hash: item.hash,
      raw: { item, removes: read.removes }
    };
  },

  async prepare(_env, id, input) {
    const target = parseHelperId(id)!;
    const settings = normalizeHelper(target.domain, target.itemId, input as Fields);
    return { form: settings, write: settings, refs: [] };
  },

  async check({ session }, id, operation) {
    if (operation === 'create') {
      await helperAdapter.checkCollision(session!, id);
    }
  },

  async deletePreview(_env, live) {
    const removes = (live.raw as { removes?: string } | undefined)?.removes;
    return removes === undefined ? {} : { removes };
  },

  async write({ session, active }, id, desired, live) {
    if (desired === undefined) {
      const { item } = live.raw as { item: StoredItem };
      await helperAdapter.delete(session!, active, item, id);
    } else if (live.absent) {
      await helperAdapter.create(session!, active, id, desired.write);
    } else {
      const { item } = live.raw as { item: StoredItem };
      await helperAdapter.update(session!, active, item, id, desired.write);
    }
    return {};
  }
};
