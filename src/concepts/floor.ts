import { registryAdapter, registryCommand } from '../apply/registry-item.ts';
import { byId, compact } from '../cli/util.ts';
import type { floorRegistry } from '../ha/schemas.ts';
import type { Concept } from './index.ts';

export interface Floor {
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

export const floor: Concept = {
  name: 'floor',
  plural: 'floors',
  get: registryCommand(
    'Floor',
    'floorRegistry',
    toFloors,
    ['id', 'name', 'level'],
    '"aliases" and "icon"'
  ),
  apply: { adapter: registryAdapter('floor'), order: 6 }
};
