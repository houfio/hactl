import type { ReferenceRule } from '../apply/store.ts';
import { filterSearch, searchFlag, filterFlag, findById, type ListFlags } from '../core/list.ts';
import { byId, compact, flag } from '../core/util.ts';
import { parseResult } from '../ha/http.ts';
import {
  entityEntries,
  type deviceRegistry,
  type entityRegistry,
  type states
} from '../ha/schemas.ts';
import { toAreas } from './area.ts';
import { areaTexts } from './area.ts';
import { toDevices } from './device.ts';
import { toFloors } from './floor.ts';
import { type KindDefinition, defineKind, type GetEnv, type HaEnv } from './kind.ts';
import { toLabels } from './label.ts';
import { registryEditHelp, registrySync, registryWrite } from './registry.ts';

interface Entity {
  readonly id: string;
  readonly name?: string;
  readonly state?: string;
  readonly area?: string;
  readonly areaFrom?: 'entity' | 'device';
  readonly device?: string;
  readonly integration?: string;
  readonly configEntry?: string;
  readonly labels?: readonly string[];
  readonly aliases?: readonly string[];
  readonly icon?: string;
  readonly entityCategory?: string;
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly lastChanged?: string;
  readonly hidden?: true;
  readonly disabled?: true;
}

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
        configEntry: entry?.config_entry_id ?? undefined,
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

/** The entity reference rule; dashboards reuse it for their `entity`/`entities` keys. */
export const entityReference: ReferenceRule = {
  kind: 'entity',
  accepts: (id) => id !== 'all' && id !== 'none'
};

/** Live entity IDs: states plus registry-only entries. */
export async function entityIds(env: HaEnv): Promise<ReadonlySet<string>> {
  const [current, registry] = await Promise.all([env.read('states'), env.read('entityRegistry')]);
  return new Set([
    ...current.map((state) => state.entity_id),
    ...registry.map((entry) => entry.entity_id)
  ]);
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

/** The registry list omits aliases; a single ID needs its extended entry too. */
async function listEntities(
  env: GetEnv,
  flags: EntityFlags,
  id: string | undefined
): Promise<Entity[]> {
  const read = env.read;
  const [current, registry, deviceRegistry, areas, floors, labels] = await Promise.all([
    read('states'),
    read('entityRegistry'),
    read('deviceRegistry'),
    read('areaRegistry'),
    read('floorRegistry'),
    read('labelRegistry')
  ]);
  const devices = toDevices(deviceRegistry);
  const areasList = toAreas(areas);
  const floorsList = toFloors(floors);
  const labelsList = toLabels(labels);
  let aliases: ReadonlyMap<string, readonly string[]> | undefined;
  if (id !== undefined) {
    const command = 'config/entity_registry/get_entries';
    const details = parseResult(
      entityEntries,
      await env.session.send(command, { entity_ids: [id] }),
      command
    );
    const entry = details[id];
    aliases = new Map([
      [
        id,
        entry === null || entry === undefined
          ? []
          : (entry.aliases ?? []).filter((alias): alias is string => alias !== null)
      ]
    ]);
  }
  if (flags.device !== undefined) {
    findById(devices, flags.device, 'device');
  }
  if (flags.area !== undefined) {
    findById(areasList, flags.area, 'area');
  }
  if (flags.floor !== undefined) {
    findById(floorsList, flags.floor, 'floor');
  }
  if (flags.label !== undefined) {
    findById(labelsList, flags.label, 'label');
  }
  const onFloor = new Set(
    areasList.filter((item) => item.floor === flags.floor).map((item) => item.id)
  );
  const filtered = toEntities(current, registry, deviceRegistry, {
    // A single id is found whether or not it is disabled or registry-only.
    all: flags.all === true || id !== undefined,
    aliases
  }).filter(
    (entity) =>
      (flags.domain === undefined || entity.id.startsWith(`${flags.domain}.`)) &&
      (flags.area === undefined || entity.area === flags.area) &&
      (flags.floor === undefined || (entity.area !== undefined && onFloor.has(entity.area))) &&
      (flags.label === undefined || entity.labels?.includes(flags.label) === true) &&
      (flags.device === undefined || entity.device === flags.device) &&
      (flags.state === undefined || entity.state === flags.state)
  );
  return flags.search === undefined
    ? filtered
    : filterSearch(filtered, flags.search, searchItem(await areaTexts(read)));
}

const searchItem = (texts: Awaited<ReturnType<typeof areaTexts>>) => (entry: Entity) => ({
  id: entry.id,
  name: entry.name,
  state: entry.state,
  area: entry.area,
  texts: [...texts(entry.area), entry.integration]
});

export const entity = defineKind({
  name: 'entity' as const,
  plural: 'entities',
  get: {
    brief: 'List entities with a state, or show one',
    help: `Prints a JSON array sorted by "id", or [] if no entities match. With an ID, prints one
object or fails with not_found. The list covers entities with a state, hidden ones
included. --all adds registry-only entities (no "state"), which an exact ID finds
anyway. Only entities marked disabled have "disabled": true. All filters must match,
even with an exact ID. An unknown --area, --device, --floor or --label is not_found.

--floor keeps entities whose "area" is on that floor. --label keeps entities carrying
the label themselves. A \`hactl call\` on a floor or label can reach entities these
filters do not list.

--state matches the entity state exactly. --search matches ID, name, area
ID or name and integration, ignoring case. --limit caps the sorted list. --count prints
{"count": n}. Neither works with an ID, and they cannot be combined.

Fields: "id", "name", "state", "area", "areaFrom", "device", "integration" and
"disabled". Absent fields are omitted. An ID adds "labels", "aliases", "icon",
"entityCategory", "attributes", "lastChanged" and "hidden" when set — "icon" and
"entityCategory" are the registry values, not state attributes. "area" is
the entity's own area or
its device's. "areaFrom" says which. When known, "configEntry" on detail is the
entry ID for hactl get integrations <entry-id> or hactl related integration <entry-id>.`,
    examples: [
      `hactl get entities --domain light --area kitchen`,
      `hactl get entities --state unavailable`,
      `hactl get entities light.kitchen`
    ],
    idBrief: 'Entity ID',
    flags: {
      domain: filterFlag('Only entities in this domain, e.g. light', 'domain'),
      area: filterFlag('Only entities in this area', 'id'),
      device: filterFlag('Only entities of this device', 'id'),
      floor: filterFlag('Only entities in an area on this floor', 'id'),
      label: filterFlag('Only entities with this label', 'id'),
      state: filterFlag('Only entities in this exact state, e.g. unavailable', 'state'),
      search: searchFlag('ID, name, area ID or name and integration'),
      all: { type: 'switch', brief: 'Also list registry-only entities' }
    },
    list: listEntities,
    summary: ['id', 'name', 'state', 'area', 'areaFrom', 'device', 'integration', 'disabled']
  },
  write: {
    order: 8,
    note: 'deletes orphaned entries only',
    deleteHelp:
      'Only orphaned registry entries can be removed. A provided entity fails with conflict because HA would register it again. Preview lists affected relationships.',
    exampleId: 'light.desk',
    help: registryEditHelp('entity'),
    input: { type: 'file', example: 'name: Desk lamp' },
    ...registryWrite('entity')
  },
  sync: registrySync('entity', 8),
  reference: {
    keys: ['entity_id'],
    accepts: entityReference.accepts,
    ids: entityIds
  },
  related: { ids: entityIds },
  async search(env) {
    const [texts, current, registry, devices] = await Promise.all([
      areaTexts(env.read),
      env.read('states'),
      env.read('entityRegistry'),
      env.read('deviceRegistry')
    ]);
    return toEntities(current, registry, devices, { all: false }).map(searchItem(texts));
  }
} satisfies KindDefinition<EntityFlags, Entity>);
