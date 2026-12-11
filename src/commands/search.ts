import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../cli/context.ts';
import { printJson } from '../cli/context.ts';
import { UsageError } from '../cli/errors.ts';
import { listFlags } from '../cli/list.ts';
import { toDevices } from '../concepts/device.ts';
import { toEntities } from '../concepts/entity.ts';
import { toFloors } from '../concepts/floor.ts';
import { toIntegrations } from '../concepts/integration.ts';
import { toLabels } from '../concepts/label.ts';
import { toServices } from '../concepts/service.ts';
import { serviceTexts } from '../concepts/service.ts';
import { withHa, type HaReader } from '../ha/http.ts';
import type { ReadName } from '../ha/schemas.ts';
import type { HaSession } from '../ha/websocket.ts';

const defaultLimit = 20;

const kinds = ['entity', 'device', 'area', 'floor', 'label', 'service', 'integration'] as const;
type Kind = (typeof kinds)[number];

const registryRead = {
  device: 'deviceRegistry',
  area: 'areaRegistry',
  floor: 'floorRegistry',
  label: 'labelRegistry',
  service: 'services',
  integration: 'configEntries'
} as const satisfies Record<string, ReadName>;

interface SearchFlags {
  readonly type?: readonly Kind[];
  readonly limit?: number;
}

interface Item {
  readonly type: Kind;
  readonly id: string;
  readonly name: string | undefined;
  readonly state: string | undefined;
  readonly area: string | undefined;
  /** Lowercased id/name/aliases/area/description values a token may match. */
  readonly fields: readonly string[];
}

/** 4 exact id, 3 id prefix, 2 exact name, 1 all tokens somewhere. */
function score({ id, name }: Item, query: string): number {
  if (id.toLowerCase() === query) {
    return 4;
  }
  if (id.toLowerCase().startsWith(query)) {
    return 3;
  }
  if (name?.toLowerCase() === query) {
    return 2;
  }
  return 1;
}

function lower(values: readonly (string | undefined)[]): string[] {
  return values.flatMap((value) => (value === undefined ? [] : [value.toLowerCase()]));
}

async function collect(
  session: HaSession,
  read: HaReader,
  wanted: ReadonlySet<Kind>
): Promise<Item[]> {
  const needsAreas = wanted.has('entity') || wanted.has('device') || wanted.has('area');
  const names = new Set<ReadName>();
  if (wanted.has('entity')) {
    for (const name of ['states', 'entityRegistry', 'deviceRegistry'] as const) {
      names.add(name);
    }
  }
  for (const kind of wanted) {
    if (kind !== 'entity') {
      names.add(registryRead[kind]);
    }
  }
  if (needsAreas) {
    names.add('areaRegistry');
  }
  const textsP = wanted.has('service') ? serviceTexts(session) : Promise.resolve({});
  await Promise.all([...names].map((name) => read(name)));
  const texts = await textsP;
  const areas = needsAreas
    ? (await read('areaRegistry')).map((area) => ({
        id: area.area_id,
        name: area.name,
        aliases: area.aliases ?? []
      }))
    : [];
  const areaName = new Map(areas.map((area) => [area.id, area.name]));
  const areaFields = (id: string | undefined) => {
    if (id === undefined) {
      return [];
    }
    const name = areaName.get(id);
    return name === undefined ? [id] : [id, name];
  };

  const items: Item[] = [];
  const add = (
    type: Kind,
    { id, name, state, area }: Pick<Item, 'id'> & Partial<Pick<Item, 'name' | 'state' | 'area'>>,
    extra: readonly (string | undefined)[]
  ) => {
    items.push({ type, id, name, state, area, fields: lower([id, name, ...extra]) });
  };
  if (wanted.has('entity')) {
    for (const entity of toEntities(
      await read('states'),
      await read('entityRegistry'),
      await read('deviceRegistry'),
      { all: false }
    )) {
      add('entity', entity, areaFields(entity.area));
    }
  }
  if (wanted.has('device')) {
    for (const device of toDevices(await read('deviceRegistry'))) {
      if (device.disabled === true) {
        continue;
      }
      add('device', device, areaFields(device.area));
    }
  }
  if (wanted.has('area')) {
    for (const area of areas) {
      add('area', area, area.aliases);
    }
  }
  if (wanted.has('floor')) {
    for (const floor of toFloors(await read('floorRegistry'))) {
      add('floor', floor, floor.aliases ?? []);
    }
  }
  if (wanted.has('label')) {
    for (const label of toLabels(await read('labelRegistry'))) {
      add('label', label, [label.description]);
    }
  }
  if (wanted.has('service')) {
    for (const service of toServices(await read('services'), texts)) {
      add('service', service, [service.description]);
    }
  }
  if (wanted.has('integration')) {
    for (const entry of toIntegrations(await read('configEntries'))) {
      add('integration', { id: entry.id, name: entry.title }, [entry.domain]);
    }
  }
  return items;
}

export const searchCommand = buildCommand<SearchFlags, [string], HactlContext>({
  docs: {
    brief: 'Search Home Assistant resources by text',
    fullDescription: `Search Home Assistant resources by text

Searches entities, devices, areas, floors, labels, services and integrations by
default. Every whitespace-separated word in <query> must occur in the result's
ID, name, area ID or name, description or aliases (area and floor results),
matching case-insensitively. For an integration the entry ID, title or domain is
searched. Scores: 4 for an exact ID, 3 for an ID prefix, 2 for an exact name, 1
otherwise. Higher scores first, ties by ID.

Prints a JSON array of {"type", "id", "name", "state", "area", "score"} with
absent fields omitted, or []. "state" appears only for entities. "area" is the
area ID. The entity set matches \`hactl get entities\` (entities with a state,
hidden included).
--type narrows the kinds searched (repeatable).

  hactl search kitchen
  hactl search "kitchen ceiling" --type entity
  hactl search sensor --type entity --type service --limit 5`
  },
  parameters: {
    flags: {
      type: {
        kind: 'enum',
        values: kinds,
        optional: true,
        variadic: true,
        brief: 'Only this resource kind (repeatable)'
      },
      limit: {
        ...listFlags.limit,
        brief: `Print at most this many results (positive whole number, default ${defaultLimit})`
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [{ brief: 'Search text', placeholder: 'query', parse: String }]
    }
  },
  async func(flags, query) {
    const trimmed = query.trim();
    if (trimmed === '') {
      throw new UsageError('the query cannot be empty');
    }
    const tokens = trimmed.toLowerCase().split(/\s+/);
    const wanted = new Set<Kind>(flags.type ?? kinds);
    const limit = flags.limit ?? defaultLimit;
    await withHa(this, async ({ session, read }) => {
      const items = await collect(session, read, wanted);
      const hits = items
        .filter((item) => tokens.every((word) => item.fields.some((f) => f.includes(word))))
        .map((item) => ({
          type: item.type,
          id: item.id,
          name: item.name,
          state: item.state,
          area: item.area,
          score: score(item, trimmed.toLowerCase())
        }))
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
        .slice(0, limit);
      printJson(this, hits);
    });
  }
});
