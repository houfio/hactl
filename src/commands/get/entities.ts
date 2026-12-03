import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import {
  areaRegistry,
  deviceRegistry,
  entityRegistry,
  states,
  toAreas,
  toDevices,
  toEntities
} from '../../resources.ts';
import {
  filterFlag,
  findById,
  idParameter,
  parseResult,
  pick,
  printItems,
  readHa
} from './read.ts';

interface EntityFlags {
  readonly domain?: string;
  readonly area?: string;
  readonly device?: string;
  readonly all?: boolean;
}

const commands = [
  'get_states',
  'config/entity_registry/list',
  'config/device_registry/list',
  'config/area_registry/list'
] as const;

export const entitiesCommand = buildCommand<EntityFlags, [string | undefined], HactlContext>({
  docs: {
    brief: 'List entities with a state, or show one',
    fullDescription: `List entities with a state, or show one

Lists entities that have a state, hidden ones included. --all adds disabled entities, which
have "disabled": true and no "state". Filters combine. An unknown --area or --device is
not_found; a domain without entities gives [].

Fields: "id", "name", "state", "area", "areaFrom", "device", "integration", "disabled".
An id adds "labels", "attributes", "lastChanged" and "hidden". Credentials anywhere in the
output, such as camera access tokens and password states, are printed as REDACTED; a secret
without a recognizable name or shape cannot be caught.
"area" is the entity's own area, else its device's; "areaFrom" says which (entity, device).

  hactl get entities --domain light --area kitchen
  hactl get entities light.kitchen`
  },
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
    const { value: results, token } = await readHa(this, commands);
    const current = parseResult(states, results[0], commands[0]);
    const registry = parseResult(entityRegistry, results[1], commands[1]);
    const devices = parseResult(deviceRegistry, results[2], commands[2]);
    const { area, device } = flags;
    if (area !== undefined) {
      findById(toAreas(parseResult(areaRegistry, results[3], commands[3])), area, 'area');
    }
    if (device !== undefined) {
      findById(toDevices(devices), device, 'device');
    }
    const entities = toEntities(
      current,
      registry,
      devices,
      // A single id is found whether or not it is disabled.
      { all: flags.all === true || id !== undefined }
    ).filter(
      (entity) =>
        (flags.domain === undefined || entity.id.startsWith(`${flags.domain}.`)) &&
        (flags.area === undefined || entity.area === flags.area) &&
        (flags.device === undefined || entity.device === flags.device)
    );
    printItems(
      this,
      entities,
      id,
      'entity',
      (entity) =>
        pick(entity, [
          'id',
          'name',
          'state',
          'area',
          'areaFrom',
          'device',
          'integration',
          'disabled'
        ]),
      token
    );
  }
});
