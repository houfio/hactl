import { byId, compact } from '../core/util.ts';
import type { floorRegistry } from '../ha/schemas.ts';
import { namedRegistry } from './named-registry.ts';

function toFloors(registry: typeof floorRegistry.infer) {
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

export const floor = namedRegistry('floor', {
  list: toFloors,
  id: (entry) => entry.floor_id,
  summary: ['id', 'name', 'level'],
  details: '"aliases" and "icon"',
  search: 'aliases',
  texts: (entry) => entry.aliases ?? [],
  example: 'Ground',
  order: 6,
  syncOrder: 0
});
