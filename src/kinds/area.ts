import { filterSearch, searchFlag, type ListFlags } from '../core/list.ts';
import { byId, compact } from '../core/util.ts';
import type { HaReader } from '../ha/http.ts';
import type { areaRegistry } from '../ha/schemas.ts';
import { defineKind, type HaEnv } from './kind.ts';
import { registryHelp, registryEditHelp, registrySync, registryWrite } from './registry.ts';

interface Area {
  readonly id: string;
  readonly name: string;
  readonly floor?: string;
  readonly labels?: readonly string[];
  readonly aliases?: readonly string[];
  readonly icon?: string;
}

export function toAreas(registry: typeof areaRegistry.infer): Area[] {
  return registry
    .map((area) =>
      compact({
        id: area.area_id,
        name: area.name,
        floor: area.floor_id ?? undefined,
        labels: area.labels,
        aliases: area.aliases,
        icon: area.icon ?? undefined
      })
    )
    .sort(byId);
}

/** The id/name texts other kinds match an `area` against in `hactl search`. */
export async function areaTexts(
  read: HaReader
): Promise<(id: string | undefined) => (string | undefined)[]> {
  const names = new Map((await read('areaRegistry')).map((area) => [area.area_id, area.name]));
  return (id) => (id === undefined ? [] : [id, names.get(id)]);
}

const ids = async (env: HaEnv): Promise<ReadonlySet<string>> =>
  new Set((await env.read('areaRegistry')).map((entry) => entry.area_id));

const searchItem = (entry: Area) => ({
  id: entry.id,
  name: entry.name,
  texts: entry.aliases ?? []
});

export const area = defineKind({
  name: 'area',
  plural: 'areas',
  get: {
    brief: 'List areas, or show one',
    help: registryHelp(['id', 'name', 'floor'], '"labels", "aliases" and "icon"'),
    idBrief: 'Area ID',
    flags: { search: searchFlag('ID, name and aliases') },
    list: async (env, flags: ListFlags & { search?: string }) =>
      filterSearch(toAreas(await env.read('areaRegistry')), flags.search, searchItem),
    summary: ['id', 'name', 'floor']
  },
  write: {
    order: 5,
    exampleId: 'office',
    help: registryEditHelp('area'),
    input: { type: 'file', example: 'name: Office' },
    ...registryWrite('area')
  },
  sync: registrySync('area', 2),
  reference: { keys: ['area_id'], ids },
  related: { ids },
  async search(env) {
    return toAreas(await env.read('areaRegistry')).map(searchItem);
  }
});
