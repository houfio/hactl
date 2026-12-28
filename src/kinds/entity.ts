import type { ReferenceRule } from '../apply/store.ts';
import { filterSearch, searchFlag, filterFlag, type ListFlags } from '../core/list.ts';
import { byId, compact, strings } from '../core/util.ts';
import type { deviceRegistry, entityRegistry, states } from '../ha/schemas.ts';
import { areaTexts } from './area.ts';
import { type KindDefinition, defineKind, type GetEnv, type HaEnv } from './kind.ts';
import {
  checkRegistryFilter,
  entityRecords,
  registryEditHelp,
  registrySync,
  registryWrite,
  restriction,
  type Restriction
} from './registry.ts';
import { templateEvidence } from './template-evidence.ts';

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
  readonly hidden?: Restriction;
  readonly disabled?: Restriction;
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
        hidden: restriction(entry?.hidden_by),
        disabled: restriction(entry?.disabled_by)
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
async function entityIds(env: HaEnv): Promise<ReadonlySet<string>> {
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
    flags.area !== undefined || flags.floor !== undefined || flags.search !== undefined
      ? read('areaRegistry')
      : [],
    flags.floor !== undefined ? read('floorRegistry') : [],
    flags.label !== undefined ? read('labelRegistry') : []
  ]);
  let aliases: ReadonlyMap<string, readonly string[]> | undefined;
  if (id !== undefined) {
    const [entry] = await entityRecords(env.session, [id]);
    aliases = new Map([[id, strings(entry?.['aliases'])]]);
  }
  checkRegistryFilter('device', flags.device, deviceRegistry);
  checkRegistryFilter('area', flags.area, areas);
  checkRegistryFilter('floor', flags.floor, floors);
  checkRegistryFilter('label', flags.label, labels);
  const onFloor =
    flags.floor === undefined
      ? undefined
      : new Set(areas.filter((area) => area.floor_id === flags.floor).map((area) => area.area_id));
  const filtered = toEntities(current, registry, deviceRegistry, {
    // A single id is found whether or not it is disabled or registry-only.
    all: flags.all === true || id !== undefined,
    aliases
  }).filter(
    (entity) =>
      (flags.domain === undefined || entity.id.startsWith(`${flags.domain}.`)) &&
      (flags.area === undefined || entity.area === flags.area) &&
      (onFloor === undefined || (entity.area !== undefined && onFloor.has(entity.area))) &&
      (flags.label === undefined || entity.labels?.includes(flags.label) === true) &&
      (flags.device === undefined || entity.device === flags.device) &&
      (flags.state === undefined || entity.state === flags.state)
  );
  return flags.search === undefined
    ? filtered
    : filterSearch(filtered, flags.search, searchItem(areaTexts(areas)));
}

const searchItem = (texts: ReturnType<typeof areaTexts>) => (entry: Entity) => ({
  id: entry.id,
  name: entry.name,
  state: entry.state,
  area: entry.area,
  texts: [...texts(entry.area), entry.integration]
});

export const entity = defineKind({
  canRename: true,
  removedTargets: (id: string) => ({ targets: [{ kind: 'entity', id }], complete: true }),
  name: 'entity' as const,
  get: {
    brief: 'List entities with a state, or show one',
    help: `Prints a JSON array sorted by "id", or [] if no entities match. With an ID, prints one
object or fails with not_found. The list covers entities with a state, hidden ones
included. --all adds registry-only entities (no "state"), which an exact ID finds
anyway. All filters must match,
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
entry ID for hactl get integration <entry-id> or hactl related integration <entry-id>.

"disabled" and "hidden" are true if a user chose it and "integration" if the integration
did. "disabled" is "device" or "config_entry" if the entity is off because its device or
config entry is disabled. --config prints every editable field, also those not set, and
false in that last case, as it describes the entity's own setting.

To see what a camera, image or other entity with a picture shows, use
hactl download <entity-id> --output <file>.`,
    examples: [
      `hactl get entity --domain light --area kitchen`,
      `hactl get entity --state unavailable`,
      `hactl get entity light.kitchen`
    ],
    idBrief: 'Entity ID',
    groupOptions: true,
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
    template: templateEvidence,
    accepts: entityReference.accepts,
    ids: entityIds
  },
  related: { ids: entityIds },
  async search(env) {
    const [areas, current, registry, devices] = await Promise.all([
      env.read('areaRegistry'),
      env.read('states'),
      env.read('entityRegistry'),
      env.read('deviceRegistry')
    ]);
    return toEntities(current, registry, devices, { all: false }).map(searchItem(areaTexts(areas)));
  }
} satisfies KindDefinition<EntityFlags, Entity>);
