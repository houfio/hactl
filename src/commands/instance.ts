import type { ActiveContext } from '../active.ts';
import type { HactlContext } from '../context.ts';
import { parseResult, withHa, type ReadResult } from '../ha.ts';
import {
  compact,
  entityEntries,
  toAreas,
  toDevices,
  toEntities,
  toFloors,
  toIntegrations,
  toLabels,
  type Area,
  type Device,
  type Entity,
  type Floor,
  type Integration,
  type Label
} from '../resources.ts';
import type { Secret } from '../secret.ts';
import type { SnapshotFile } from '../snapshot.ts';
import { findById, pick } from './get/read.ts';

/** The reads entity lists, snapshots and diffs all need. */
interface InstanceData {
  readonly current: ReadResult<'states'>;
  readonly registry: ReadResult<'entityRegistry'>;
  readonly deviceRegistry: ReadResult<'deviceRegistry'>;
  readonly devices: readonly Device[];
  readonly areas: readonly Area[];
  readonly floors: readonly Floor[];
  readonly labels: readonly Label[];
  readonly integrations: readonly Integration[];
  /** Entity aliases, fetched per id via get_entries — the registry list omits them. */
  readonly aliases?: ReadonlyMap<string, readonly string[]>;
}

/**
 * The registry list cannot carry aliases, so `aliasIds` names the entity IDs to fetch
 * them for via config/entity_registry/get_entries, computed from the first reads.
 */
export async function readInstance(
  context: HactlContext,
  active?: ActiveContext,
  aliasIds?: (data: InstanceData) => readonly string[]
): Promise<{ readonly data: InstanceData; readonly token: Secret }> {
  return withHa(
    context,
    async ({ session, read, token }) => {
      const [current, registry, deviceRegistry, areas, floors, labels, entries] = await Promise.all(
        [
          read('states'),
          read('entityRegistry'),
          read('deviceRegistry'),
          read('areaRegistry'),
          read('floorRegistry'),
          read('labelRegistry'),
          read('configEntries')
        ]
      );
      const data: InstanceData = {
        current,
        registry,
        deviceRegistry,
        devices: toDevices(deviceRegistry),
        areas: toAreas(areas),
        floors: toFloors(floors),
        labels: toLabels(labels),
        integrations: toIntegrations(entries)
      };
      const ids = aliasIds?.(data) ?? [];
      if (ids.length === 0) {
        return { data, token };
      }
      const command = 'config/entity_registry/get_entries';
      const details = parseResult(
        entityEntries,
        await session.send(command, { entity_ids: ids }),
        command,
        token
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
      return { data: { ...data, aliases }, token };
    },
    active
  );
}

/** Entity filters `snapshot`/`diff` scope records share with `get entities`. */
interface EntityScope {
  readonly domain?: string | undefined;
  readonly area?: string | undefined;
  readonly floor?: string | undefined;
  readonly label?: string | undefined;
  readonly all?: boolean | undefined;
}

/** An entity scope plus whether entity attributes are recorded. */
interface SnapshotInput extends EntityScope {
  readonly attributes?: boolean | undefined;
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

const entityFields = [
  'id',
  'name',
  'state',
  'area',
  'areaFrom',
  'device',
  'integration',
  'disabled',
  'labels',
  'aliases',
  'hidden',
  'icon'
] as const;
const deviceFields = [
  'id',
  'name',
  'area',
  'manufacturer',
  'model',
  'integrations',
  'labels',
  'disabled',
  'via',
  'entryType'
] as const;
const areaFields = ['id', 'name', 'floor', 'labels', 'aliases', 'icon'] as const;
const floorFields = ['id', 'name', 'level', 'aliases', 'icon'] as const;
const labelFields = ['id', 'name', 'description', 'color', 'icon'] as const;
const configEntryFields = ['id', 'domain', 'title', 'state', 'disabled'] as const;

const strings = (values: readonly (string | undefined)[]): string[] =>
  values.filter((value): value is string => value !== undefined);

/**
 * The sections a snapshot records. Unscoped keeps everything; scoped keeps the filtered
 * entities plus, transitively, what they and the scope reference.
 */
export function buildSnapshot(
  data: InstanceData,
  scope: SnapshotInput,
  capturedAt: string,
  targetFingerprint: string
): SnapshotFile {
  const found = checkScope(data, scope);
  const scopedEntities = entitiesInScope(data, scope);
  const scoped =
    scope.domain !== undefined ||
    scope.area !== undefined ||
    scope.floor !== undefined ||
    scope.label !== undefined;
  const deviceIds = new Set(strings(scopedEntities.map((entity) => entity.device)));
  const devices = scoped ? data.devices.filter((item) => deviceIds.has(item.id)) : data.devices;
  const areaIds = new Set(
    strings([
      ...scopedEntities.map((entity) => entity.area),
      ...devices.map((device) => device.area),
      found.area?.id
    ])
  );
  const areas = scoped ? data.areas.filter((item) => areaIds.has(item.id)) : data.areas;
  const floorIds = new Set(strings([...areas.map((area) => area.floor), found.floor?.id]));
  const floors = scoped ? data.floors.filter((item) => floorIds.has(item.id)) : data.floors;
  const labelIds = new Set(
    strings([
      ...scopedEntities.flatMap((entity) => entity.labels ?? []),
      ...devices.flatMap((device) => device.labels ?? []),
      ...areas.flatMap((area) => area.labels ?? []),
      found.label?.id
    ])
  );
  const labels = scoped ? data.labels.filter((item) => labelIds.has(item.id)) : data.labels;
  const entryOfEntity = new Map(data.registry.map((entry) => [entry.entity_id, entry]));
  const entryOfDevice = new Map(data.deviceRegistry.map((entry) => [entry.id, entry]));
  const entryIds = new Set(
    strings([
      ...scopedEntities.map((entity) => entryOfEntity.get(entity.id)?.config_entry_id ?? undefined),
      ...devices.flatMap((device) => entryOfDevice.get(device.id)?.config_entries ?? [])
    ])
  );
  const configEntries = (
    scoped ? data.integrations.filter((item) => entryIds.has(item.id)) : data.integrations
  ).map((item) => pick(item, configEntryFields));
  return {
    schemaVersion: 3,
    capturedAt,
    targetFingerprint,
    scope: compact({ ...scope }),
    entities: scopedEntities.map((entity) =>
      pick(entity, scope.attributes === true ? [...entityFields, 'attributes'] : entityFields)
    ),
    devices: devices.map((item) => pick(item, deviceFields)),
    areas: areas.map((item) => pick(item, areaFields)),
    floors: floors.map((item) => pick(item, floorFields)),
    labels: labels.map((item) => pick(item, labelFields)),
    configEntries
  };
}
