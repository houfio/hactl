import { buildCommand } from '@stricli/core';
import { registryAdapter } from '../apply/registry-item.ts';
import type { HactlContext } from '../cli/context.ts';
import {
  checkListFlags,
  filterFlag,
  findById,
  idParameter,
  listFlags,
  pick,
  printItems,
  type ListFlags
} from '../cli/list.ts';
import { byId, compact, flag } from '../cli/util.ts';
import { type ReadResult, parseResult, withHa } from '../ha/http.ts';
import {
  entityEntries,
  type deviceRegistry,
  type entityRegistry,
  type states
} from '../ha/schemas.ts';
import type { ActiveContext } from '../local/active.ts';
import { type Area, toAreas } from './area.ts';
import { type Device, toDevices } from './device.ts';
import { type Floor, toFloors } from './floor.ts';
import type { Concept } from './index.ts';
import { type Label, toLabels } from './label.ts';

export interface Entity {
  readonly id: string;
  readonly name?: string;
  readonly state?: string;
  readonly area?: string;
  readonly areaFrom?: 'entity' | 'device';
  readonly device?: string;
  readonly integration?: string;
  readonly labels?: readonly string[];
  readonly aliases?: readonly string[];
  readonly icon?: string;
  readonly entityCategory?: string;
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly lastChanged?: string;
  readonly hidden?: true;
  readonly disabled?: true;
}

/** `T` with every field that may be `undefined` made optional instead. */

/** Entities with a state, plus registry-only ones when `all` is set. */
export function toEntities(
  current: typeof states.infer,
  registry: typeof entityRegistry.infer,
  devices: typeof deviceRegistry.infer,
  options: {
    readonly all: boolean;
    readonly aliases?: ReadonlyMap<string, readonly string[]> | undefined;
  }
): Entity[] {
  const stateOf = new Map(current.map((state) => [state.entity_id, state]));
  const entryOf = new Map(registry.map((entry) => [entry.entity_id, entry]));
  const deviceOf = new Map(devices.map((device) => [device.id, device]));
  const ids = new Set([...stateOf.keys(), ...(options.all ? entryOf.keys() : [])]);
  return [...ids]
    .map((id) => {
      const state = stateOf.get(id);
      const entry = entryOf.get(id);
      const device = entry?.device_id ?? undefined;
      const friendlyName = state?.attributes['friendly_name'];
      const owner = device === undefined ? undefined : deviceOf.get(device);
      const ownArea = entry?.area_id ?? undefined;
      const area = ownArea ?? owner?.area_id ?? undefined;
      const areaFrom: Entity['areaFrom'] =
        area === undefined ? undefined : ownArea === undefined ? 'device' : 'entity';
      const aliases =
        options.aliases?.get(id) ??
        (entry?.aliases ?? []).filter((alias): alias is string => alias !== null);
      return compact({
        id,
        // The entity's own short name: a device's main entity has none and takes the device's.
        name:
          entry?.name ??
          entry?.original_name ??
          (entry?.has_entity_name === true && owner !== undefined
            ? (owner.name_by_user ?? owner.name)
            : undefined) ??
          (typeof friendlyName === 'string' ? friendlyName : undefined),
        state: state?.state,
        area,
        areaFrom,
        device,
        integration: entry?.platform,
        labels: entry?.labels,
        aliases: aliases.length === 0 ? undefined : aliases,
        icon: entry?.icon ?? undefined,
        entityCategory: entry?.entity_category ?? undefined,
        attributes: state?.attributes,
        lastChanged: state?.last_changed,
        hidden: flag(entry?.hidden_by),
        disabled: flag(entry?.disabled_by)
      });
    })
    .sort(byId);
}

/** The reads `get entities` needs. */
interface InstanceData {
  readonly current: ReadResult<'states'>;
  readonly registry: ReadResult<'entityRegistry'>;
  readonly deviceRegistry: ReadResult<'deviceRegistry'>;
  readonly devices: readonly Device[];
  readonly areas: readonly Area[];
  readonly floors: readonly Floor[];
  readonly labels: readonly Label[];
  readonly aliases?: ReadonlyMap<string, readonly string[]>;
}

/** `aliasIds` picks the entities whose aliases get_entries fetches; the registry list omits them. */
async function readInstance(
  context: HactlContext,
  active?: ActiveContext,
  aliasIds?: (data: InstanceData) => readonly string[]
): Promise<{ readonly data: InstanceData }> {
  return withHa(
    context,
    async ({ session, read }) => {
      const [current, registry, deviceRegistry, areas, floors, labels] = await Promise.all([
        read('states'),
        read('entityRegistry'),
        read('deviceRegistry'),
        read('areaRegistry'),
        read('floorRegistry'),
        read('labelRegistry')
      ]);
      const data: InstanceData = {
        current,
        registry,
        deviceRegistry,
        devices: toDevices(deviceRegistry),
        areas: toAreas(areas),
        floors: toFloors(floors),
        labels: toLabels(labels)
      };
      const ids = aliasIds?.(data) ?? [];
      if (ids.length === 0) {
        return { data };
      }
      const command = 'config/entity_registry/get_entries';
      const details = parseResult(
        entityEntries,
        await session.send(command, { entity_ids: ids }),
        command
      );
      const aliases = new Map<string, readonly string[]>();
      for (const id of ids) {
        const entry = details[id];
        aliases.set(
          id,
          entry === null || entry === undefined
            ? []
            : (entry.aliases ?? []).filter((alias): alias is string => alias !== null)
        );
      }
      return { data: { ...data, aliases } };
    },
    active
  );
}

interface EntityScope {
  readonly domain?: string | undefined;
  readonly area?: string | undefined;
  readonly floor?: string | undefined;
  readonly label?: string | undefined;
  readonly all?: boolean | undefined;
}

/** Fails not_found on unknown scope ids; the found items are the scope's own records. */
function checkScope(
  data: InstanceData,
  scope: EntityScope
): { area?: Area; floor?: Floor; label?: Label } {
  return {
    ...(scope.area === undefined ? {} : { area: findById(data.areas, scope.area, 'area') }),
    ...(scope.floor === undefined ? {} : { floor: findById(data.floors, scope.floor, 'floor') }),
    ...(scope.label === undefined ? {} : { label: findById(data.labels, scope.label, 'label') })
  };
}

function entitiesInScope(data: InstanceData, scope: EntityScope): Entity[] {
  const onFloor = new Set(
    data.areas.filter((item) => item.floor === scope.floor).map((item) => item.id)
  );
  return toEntities(data.current, data.registry, data.deviceRegistry, {
    all: scope.all === true,
    aliases: data.aliases
  }).filter(
    (entity) =>
      (scope.domain === undefined || entity.id.startsWith(`${scope.domain}.`)) &&
      (scope.area === undefined || entity.area === scope.area) &&
      (scope.floor === undefined || (entity.area !== undefined && onFloor.has(entity.area))) &&
      (scope.label === undefined || entity.labels?.includes(scope.label) === true)
  );
}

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

--state matches the entity state exactly. --search matches ID, name, area
ID and integration, ignoring case. --limit caps the sorted list. --count prints
{"count": n}. Neither works with an ID, and they cannot be combined.

Fields: "id", "name", "state", "area", "areaFrom", "device", "integration" and
"disabled". Absent fields are omitted. An ID adds "labels", "aliases", "icon",
"entityCategory", "attributes", "lastChanged" and "hidden" when set — "icon" and
"entityCategory" are the registry values, not state attributes. "area" is
the entity's own area or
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
    const { data } = await readInstance(this, undefined, id === undefined ? undefined : () => [id]);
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
        (flags.state === undefined || entity.state === flags.state) &&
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
      flags
    );
  }
});

export const entity: Concept = {
  name: 'entity',
  plural: 'entities',
  get: entitiesCommand,
  apply: {
    adapter: registryAdapter('entity'),
    order: 8,
    note: 'deletes orphaned entries only'
  }
};
