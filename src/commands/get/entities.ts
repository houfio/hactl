import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import { redactData } from '../../redact.ts';
import {
  areaRegistry,
  deviceRegistry,
  entityRegistry,
  floorRegistry,
  labelRegistry,
  states,
  toAreas,
  toDevices,
  toEntities,
  toFloors,
  toLabels,
  type Entity
} from '../../resources.ts';
import {
  applyLimit,
  checkListFlags,
  filterFlag,
  findById,
  idParameter,
  listFlags,
  parseResult,
  pick,
  printItems,
  readHa,
  type ListFlags
} from './read.ts';

interface EntityFlags extends ListFlags {
  readonly domain?: string;
  readonly area?: string;
  readonly device?: string;
  readonly floor?: string;
  readonly label?: string;
  readonly state?: string;
  readonly search?: string;
  readonly all?: boolean;
}

const commands = [
  'get_states',
  'config/entity_registry/list',
  'config/device_registry/list',
  'config/area_registry/list',
  'config/floor_registry/list',
  'config/label_registry/list'
] as const;

function matchesSearch(entity: Entity, search: string): boolean {
  const needle = search.toLowerCase();
  return [entity.id, entity.name, entity.area, entity.integration].some(
    (field) => field?.toLowerCase().includes(needle) === true
  );
}

export const entitiesCommand = buildCommand<EntityFlags, [string | undefined], HactlContext>({
  docs: {
    brief: 'List entities with a state, or show one',
    fullDescription: `List entities with a state, or show one

Lists entities that have a state, hidden ones included. --all adds registry-only entities,
which have no "state". An exact entity id can find a registry-only entity without --all.
Only entities marked disabled have "disabled": true. All filters must match, even with
an exact id. An unknown --area, --device, --floor or --label is not_found; a domain without
entities gives [] when listing.

--floor keeps entities whose "area" is on that floor. --label keeps entities that carry the
label themselves, not through their device or area. A \`hactl call\` targeting a floor or
label can therefore reach other entities than these filters list.

--state keeps entities whose printed (redacted) state exactly matches the given value,
e.g. unavailable. --search keeps entities whose id, name, area or integration contains
the text, ignoring case.
--limit caps the sorted list; --count prints {"count": n} for all matches. Neither can be
used with an id, and they cannot be combined.

Fields: "id", "name" when available, "state", "area", "areaFrom", "device", "integration", "disabled".
An id adds "labels", "attributes", "lastChanged" and "hidden". Credentials anywhere in the
output, such as camera access tokens and password states, are printed as REDACTED; a secret
without a recognizable name or shape cannot be caught.
"area" is the entity's own area, else its device's; "areaFrom" says which (entity, device).

  hactl get entities --domain light --area kitchen
  hactl get entities --state unavailable
  hactl get entities light.kitchen`
  },
  parameters: {
    flags: {
      domain: filterFlag('Only entities in this domain, e.g. light', 'domain'),
      area: filterFlag('Only entities in this area', 'id'),
      device: filterFlag('Only entities of this device', 'id'),
      floor: filterFlag('Only entities in an area on this floor', 'id'),
      label: filterFlag('Only entities with this label', 'id'),
      state: filterFlag('Only entities in this exact state, e.g. unavailable', 'state'),
      search: filterFlag('Only entities whose id, name, area or integration contains this', 'text'),
      all: { kind: 'boolean', optional: true, brief: 'Also list registry-only entities' },
      ...listFlags
    },
    positional: { kind: 'tuple', parameters: [idParameter('Entity id')] }
  },
  async func(flags, id) {
    checkListFlags(flags, id);
    const { value: results, token } = await readHa(this, commands);
    const current = parseResult(states, results[0], commands[0], token);
    const registry = parseResult(entityRegistry, results[1], commands[1], token);
    const devices = parseResult(deviceRegistry, results[2], commands[2], token);
    const areas = toAreas(parseResult(areaRegistry, results[3], commands[3], token));
    const { area, device, floor, label } = flags;
    if (area !== undefined) {
      findById(areas, area, 'area');
    }
    if (device !== undefined) {
      findById(toDevices(devices), device, 'device');
    }
    if (floor !== undefined) {
      findById(
        toFloors(parseResult(floorRegistry, results[4], commands[4], token)),
        floor,
        'floor'
      );
    }
    if (label !== undefined) {
      findById(
        toLabels(parseResult(labelRegistry, results[5], commands[5], token)),
        label,
        'label'
      );
    }
    const onFloor = new Set(areas.filter((item) => item.floor === floor).map((item) => item.id));
    const entities = toEntities(
      current,
      registry,
      devices,
      // A single id is found whether or not it is disabled.
      { all: flags.all === true || id !== undefined }
    ).filter(
      (entity) =>
        (flags.domain === undefined || entity.id.startsWith(`${flags.domain}.`)) &&
        (area === undefined || entity.area === area) &&
        (device === undefined || entity.device === device) &&
        (floor === undefined || (entity.area !== undefined && onFloor.has(entity.area))) &&
        (label === undefined || entity.labels?.includes(label) === true) &&
        (flags.state === undefined || redactData(entity.state, token) === flags.state) &&
        (flags.search === undefined || matchesSearch(entity, flags.search))
    );
    if (flags.count === true) {
      printJson(this, { count: entities.length });
      return;
    }
    printItems(
      this,
      applyLimit(entities, flags.limit),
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
