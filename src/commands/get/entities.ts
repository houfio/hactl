import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { deviceRegistry, entityRegistry, states, toEntities } from '../../resources.ts';
import { filterFlag, idParameter, parseResult, pick, printItems, readHa } from './read.ts';

interface EntityFlags {
  readonly domain?: string;
  readonly area?: string;
  readonly device?: string;
  readonly all?: boolean;
}

const commands = [
  'get_states',
  'config/entity_registry/list',
  'config/device_registry/list'
] as const;

export const entitiesCommand = buildCommand<EntityFlags, [string | undefined], HactlContext>({
  docs: { brief: 'List entities with a state, or show one' },
  parameters: {
    flags: {
      domain: filterFlag('Only entities in this domain, e.g. light', 'domain'),
      area: filterFlag('Only entities in this area', 'id'),
      device: filterFlag('Only entities of this device', 'id'),
      all: { kind: 'boolean', optional: true, brief: 'Also list disabled entities' }
    },
    positional: { kind: 'tuple', parameters: [idParameter('Entity id')] }
  },
  async func(flags, id) {
    const [current, registry, devices] = await readHa(this, commands);
    const entities = toEntities(
      parseResult(states, current, 'get_states'),
      parseResult(entityRegistry, registry, 'config/entity_registry/list'),
      parseResult(deviceRegistry, devices, 'config/device_registry/list'),
      // A single id is found whether or not it is disabled.
      { all: flags.all === true || id !== undefined }
    ).filter(
      (entity) =>
        (flags.domain === undefined || entity.id.startsWith(`${flags.domain}.`)) &&
        (flags.area === undefined || entity.area === flags.area) &&
        (flags.device === undefined || entity.device === flags.device)
    );
    printItems(this, entities, id, 'entity', (entity) =>
      pick(entity, ['id', 'name', 'state', 'area', 'device', 'disabled'])
    );
  }
});
