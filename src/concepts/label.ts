import { registryAdapter, registryCommand } from '../apply/registry-item.ts';
import { byId, compact } from '../cli/util.ts';
import type { labelRegistry } from '../ha/schemas.ts';
import type { Concept } from './index.ts';

export interface Label {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly color?: string;
  readonly icon?: string;
}

export function toLabels(registry: typeof labelRegistry.infer): Label[] {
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

export const label: Concept = {
  name: 'label',
  plural: 'labels',
  get: registryCommand(
    'Label',
    'labelRegistry',
    toLabels,
    ['id', 'name', 'description'],
    '"color" and "icon"'
  ),
  apply: { adapter: registryAdapter('label'), order: 7 }
};
