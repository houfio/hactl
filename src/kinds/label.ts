import { byId, compact } from '../core/util.ts';
import type { labelRegistry } from '../ha/schemas.ts';
import { defineKind, type HaEnv } from './kind.ts';
import { registryHelp, registryEditHelp, registrySync, registryWrite } from './registry.ts';

interface Label {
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

const ids = async (env: HaEnv): Promise<ReadonlySet<string>> =>
  new Set((await env.read('labelRegistry')).map((entry) => entry.label_id));

export const label = defineKind({
  name: 'label',
  plural: 'labels',
  get: {
    brief: 'List labels, or show one',
    help: registryHelp(['id', 'name', 'description'], '"color" and "icon"'),
    idBrief: 'Label ID',
    list: async (env) => toLabels(await env.read('labelRegistry')),
    summary: ['id', 'name', 'description']
  },
  write: {
    order: 7,
    exampleId: 'guest',
    help: registryEditHelp('label'),
    input: { type: 'file', example: 'name: Guest' },
    ...registryWrite('label')
  },
  sync: registrySync('label', 1),
  reference: { keys: ['label_id'], ids },
  related: { ids },
  async search(env) {
    return toLabels(await env.read('labelRegistry')).map((entry) => ({
      id: entry.id,
      name: entry.name,
      texts: [entry.description]
    }));
  }
});
