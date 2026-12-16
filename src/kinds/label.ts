import { byId, compact } from '../core/util.ts';
import type { labelRegistry } from '../ha/schemas.ts';
import { namedRegistry } from './named-registry.ts';

function toLabels(registry: typeof labelRegistry.infer) {
  return registry
    .map((label) =>
      compact({
        id: label.label_id,
        name: label.name,
        description: label.description ?? undefined,
        color: label.color ?? undefined,
        icon: label.icon ?? undefined
      })
    )
    .sort(byId);
}

export const label = namedRegistry('label', {
  list: toLabels,
  id: (entry) => entry.label_id,
  summary: ['id', 'name', 'description'],
  details: '"color" and "icon"',
  search: 'description',
  texts: (entry) => [entry.description],
  example: 'Guest',
  order: 7,
  syncOrder: 1
});
