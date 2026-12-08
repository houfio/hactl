import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../context.ts';
import { printJson } from '../context.ts';
import { UsageError } from '../errors.ts';
import { withHa, type HaReader } from '../ha.ts';
import { redactData } from '../redact.ts';
import {
  toDevices,
  toEntities,
  toFloors,
  toIntegrations,
  toLabels,
  toServices,
  type ReadName
} from '../resources.ts';
import type { Secret } from '../secret.ts';
import type { HaSession } from '../ws.ts';
import { listFlags } from './get/read.ts';
import { serviceTexts } from './get/services.ts';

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
  readonly all?: boolean;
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
  token: Secret,
  wanted: ReadonlySet<Kind>,
  all: boolean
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
  const textsP = wanted.has('service') ? serviceTexts(session, token) : Promise.resolve({});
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
      { all }
    )) {
      add('entity', entity, areaFields(entity.area));
    }
  }
  if (wanted.has('device')) {
    for (const device of toDevices(await read('deviceRegistry'))) {
      if (device.disabled === true && !all) {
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
ID, name, area ID or name, description, or aliases (aliases are searched for
area and floor results) — for an integration, its config entry ID, title or
domain.
Matching ignores case. Scores are 4 for an exact ID, 3 for an ID prefix, 2 for an exact
name and 1 for other matches. Higher scores come first; ties sort by ID.

Prints a JSON array of {"type", "id", "name", "state", "area", "score"} with absent fields
omitted. "state" appears only for entities, and "area" is the area ID. The entity set is the
same as \`hactl get entities\` (entities with a state, hidden included); --all adds
registry-only entities and disabled devices. --type narrows the kinds searched; repeat it
for more than one. --limit caps the output (default ${defaultLimit}). No matches give [].

Only reads: it changes nothing and needs no SSH.

Credentials are printed as REDACTED; a secret without a recognizable name or shape cannot be
caught.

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
        brief: 'Only this resource kind; repeat for more'
      },
      limit: {
        ...listFlags.limit,
        brief: `Print at most this many results (positive whole number, default ${defaultLimit})`
      },
      all: {
        kind: 'boolean',
        optional: true,
        brief: 'Also search registry-only entities and disabled devices'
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
    await withHa(this, async ({ session, token, read }) => {
      const items = await collect(session, read, token, wanted, flags.all === true);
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
      printJson(this, redactData(hits, token));
    });
  }
});
