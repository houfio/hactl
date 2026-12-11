import type { ActiveContext } from '../active.ts';
import type { HactlContext } from '../context.ts';
import { parseResult, withHa, type ReadResult } from '../ha.ts';
import {
  entityEntries,
  toAreas,
  toDevices,
  toEntities,
  toFloors,
  toLabels,
  type Area,
  type Device,
  type Entity,
  type Floor,
  type Label
} from '../resources.ts';
import { findById } from './get/read.ts';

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
export async function readInstance(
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

/** The `get entities` filters. */
interface EntityScope {
  readonly domain?: string | undefined;
  readonly area?: string | undefined;
  readonly floor?: string | undefined;
  readonly label?: string | undefined;
  readonly all?: boolean | undefined;
}

/** Fails not_found on unknown scope ids; the found items are the scope's own records. */
export function checkScope(
  data: InstanceData,
  scope: EntityScope
): { area?: Area; floor?: Floor; label?: Label } {
  return {
    ...(scope.area === undefined ? {} : { area: findById(data.areas, scope.area, 'area') }),
    ...(scope.floor === undefined ? {} : { floor: findById(data.floors, scope.floor, 'floor') }),
    ...(scope.label === undefined ? {} : { label: findById(data.labels, scope.label, 'label') })
  };
}

export function entitiesInScope(data: InstanceData, scope: EntityScope): Entity[] {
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
