import type { ActiveContext } from '../active.ts';
import type { HactlContext } from '../context.ts';
import {
  areaRegistry,
  compact,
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
  type Area,
  type Device,
  type Entity,
  type Floor,
  type Label
} from '../resources.ts';
import type { Secret } from '../secret.ts';
import type { SnapshotFile } from '../snapshot.ts';
import { findById, parseResult, pick, readHa } from './get/read.ts';

const commands = [
  'get_states',
  'config/entity_registry/list',
  'config/device_registry/list',
  'config/area_registry/list',
  'config/floor_registry/list',
  'config/label_registry/list'
] as const;

/** The six reads entity lists, snapshots and diffs all need. */
interface InstanceData {
  readonly current: typeof states.infer;
  readonly registry: typeof entityRegistry.infer;
  readonly deviceRegistry: typeof deviceRegistry.infer;
  readonly devices: readonly Device[];
  readonly areas: readonly Area[];
  readonly floors: readonly Floor[];
  readonly labels: readonly Label[];
}

export async function readInstance(
  context: HactlContext,
  active?: ActiveContext
): Promise<{ readonly data: InstanceData; readonly token: Secret }> {
  const { value: results, token } = await readHa(context, commands, active);
  const registry = parseResult(entityRegistry, results[1], commands[1], token);
  const deviceRegistryList = parseResult(deviceRegistry, results[2], commands[2], token);
  return {
    data: {
      current: parseResult(states, results[0], commands[0], token),
      registry,
      deviceRegistry: deviceRegistryList,
      devices: toDevices(deviceRegistryList),
      areas: toAreas(parseResult(areaRegistry, results[3], commands[3], token)),
      floors: toFloors(parseResult(floorRegistry, results[4], commands[4], token)),
      labels: toLabels(parseResult(labelRegistry, results[5], commands[5], token))
    },
    token
  };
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
    all: scope.all === true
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
  'disabled'
] as const;
const deviceFields = ['id', 'name', 'area', 'manufacturer', 'model', 'integrations'] as const;
const areaFields = ['id', 'name', 'floor'] as const;
const floorFields = ['id', 'name', 'level'] as const;
const labelFields = ['id', 'name', 'description'] as const;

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
  return {
    schemaVersion: 2,
    capturedAt,
    targetFingerprint,
    scope: compact({ ...scope }),
    entities: scopedEntities.map((entity) =>
      pick(entity, scope.attributes === true ? [...entityFields, 'attributes'] : entityFields)
    ),
    devices: devices.map((item) => pick(item, deviceFields)),
    areas: areas.map((item) => pick(item, areaFields)),
    floors: floors.map((item) => pick(item, floorFields)),
    labels: labels.map((item) => pick(item, labelFields))
  };
}
