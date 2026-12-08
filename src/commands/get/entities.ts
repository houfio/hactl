import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { redactData } from '../../redact.ts';
import type { Entity } from '../../resources.ts';
import { checkScope, entitiesInScope, readInstance } from '../instance.ts';
import {
  checkListFlags,
  filterFlag,
  findById,
  idParameter,
  listFlags,
  pick,
  printItems,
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

Prints a JSON array sorted by "id", or [] if no entities match. With an ID, prints one
object or fails with not_found. The list covers entities with a state, hidden ones
included. --all adds registry-only entities (no "state"), which an exact ID finds
anyway. Only entities marked disabled have "disabled": true. All filters must match,
even with an exact ID. An unknown --area, --device, --floor or --label is not_found.

--floor keeps entities whose "area" is on that floor. --label keeps entities carrying
the label themselves. A \`hactl call\` on a floor or label can reach entities these
filters do not list.

--state matches the printed (redacted) state exactly. --search matches ID, name, area
ID and integration, ignoring case. --limit caps the sorted list. --count prints
{"count": n}. Neither works with an ID, and they cannot be combined.

Fields: "id", "name", "state", "area", "areaFrom", "device", "integration" and
"disabled". Absent fields are omitted. An ID adds "labels", "aliases", "icon",
"entityCategory", "attributes", "lastChanged" and "hidden" when set — "icon" and
"entityCategory" are the registry values, not state attributes. Recognizable
secrets print as REDACTED. Others may not. "area" is the entity's own area or
its device's. "areaFrom" says which.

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
      search: filterFlag(
        'Only entities whose ID, name, area ID or integration contains this',
        'text'
      ),
      all: { kind: 'boolean', optional: true, brief: 'Also list registry-only entities' },
      ...listFlags
    },
    positional: { kind: 'tuple', parameters: [idParameter('Entity ID')] }
  },
  async func(flags, id) {
    checkListFlags(flags, id);
    // The registry list omits aliases; a single ID needs its extended entry too.
    const { data, token } = await readInstance(
      this,
      undefined,
      id === undefined ? undefined : () => [id]
    );
    const { device } = flags;
    if (device !== undefined) {
      findById(data.devices, device, 'device');
    }
    checkScope(data, flags);
    const entities = entitiesInScope(data, {
      domain: flags.domain,
      area: flags.area,
      floor: flags.floor,
      label: flags.label,
      // A single id is found whether or not it is disabled.
      all: flags.all === true || id !== undefined
    }).filter(
      (entity) =>
        (device === undefined || entity.device === device) &&
        (flags.state === undefined || redactData(entity.state, token) === flags.state) &&
        (flags.search === undefined || matchesSearch(entity, flags.search))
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
      token,
      flags
    );
  }
});
