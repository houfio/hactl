import { byId, compact } from '../core/util.ts';
import type { floorRegistry } from '../ha/schemas.ts';
import { defineKind, type HaEnv } from './kind.ts';
import { registryHelp, registryEditHelp, registrySync, registryWrite } from './registry.ts';

interface Floor {
  readonly id: string;
  readonly name: string;
  readonly level?: number;
  readonly aliases?: readonly string[];
  readonly icon?: string;
}

export function toFloors(registry: typeof floorRegistry.infer): Floor[] {
  return registry
    .map((floor) =>
      compact({
        id: floor.floor_id,
        name: floor.name,
        level: floor.level ?? undefined,
        aliases: floor.aliases,
        icon: floor.icon ?? undefined
      })
    )
    .sort(byId);
}

const ids = async (env: HaEnv): Promise<ReadonlySet<string>> =>
  new Set((await env.read('floorRegistry')).map((entry) => entry.floor_id));

export const floor = defineKind({
  name: 'floor',
  plural: 'floors',
  get: {
    brief: 'List floors, or show one',
    help: registryHelp(['id', 'name', 'level'], '"aliases" and "icon"'),
    idBrief: 'Floor ID',
    list: async (env) => toFloors(await env.read('floorRegistry')),
    summary: ['id', 'name', 'level']
  },
  write: {
    order: 6,
    exampleId: 'ground',
    help: registryEditHelp('floor'),
    input: { type: 'file', example: 'name: Ground' },
    ...registryWrite('floor')
  },
  sync: registrySync('floor', 0),
  reference: { keys: ['floor_id'], ids },
  related: { ids },
  async search(env) {
    return toFloors(await env.read('floorRegistry')).map((entry) => ({
      id: entry.id,
      name: entry.name,
      texts: entry.aliases ?? []
    }));
  }
});
