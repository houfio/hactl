import { registryAdapter, registryCommand } from '../apply/registry-item.ts';
import { byId, compact } from '../cli/util.ts';
import type { areaRegistry } from '../ha/schemas.ts';
import type { Concept } from './index.ts';

export interface Area {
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

export const area: Concept = {
  name: 'area',
  plural: 'areas',
  get: registryCommand(
    'Area',
    'areaRegistry',
    toAreas,
    ['id', 'name', 'floor'],
    '"labels", "aliases" and "icon"'
  ),
  apply: { adapter: registryAdapter('area'), order: 5 }
};
