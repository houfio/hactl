import { byId, compact } from '../core/util.ts';
import type { areaRegistry } from '../ha/schemas.ts';
import { namedRegistry } from './named-registry.ts';

export function toAreas(registry: typeof areaRegistry.infer) {
  return registry
    .map((area) =>
      compact({
        id: area.area_id,
        name: area.name,
        floor: area.floor_id ?? undefined,
        labels: area.labels,
        aliases: area.aliases,
        icon: area.icon ?? undefined,
        temperatureEntity: area.temperature_entity_id ?? undefined,
        humidityEntity: area.humidity_entity_id ?? undefined
      })
    )
    .sort(byId);
}

/** The id/name texts other kinds match an `area` against in `hactl search`. */
export function areaTexts(areas: typeof areaRegistry.infer) {
  const names = new Map(areas.map((area) => [area.area_id, area.name]));
  return (id: string | undefined) => (id === undefined ? [] : [id, names.get(id)]);
}

export const area = namedRegistry('area', {
  list: toAreas,
  id: (entry) => entry.area_id,
  summary: ['id', 'name', 'floor'],
  details: '"labels", "aliases", "icon", "temperatureEntity" and "humidityEntity"',
  search: 'aliases',
  texts: (entry) => entry.aliases ?? [],
  example: 'Office',
  order: 5,
  syncOrder: 2
});
