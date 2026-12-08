import { entityConfigId, type ConfigKind, type Reference } from '../config-store.ts';
import { ConflictError } from '../errors.ts';
import { haReader, readHa } from '../ha.ts';
import type { Secret } from '../secret.ts';
import type { HaSession } from '../ws.ts';

interface ReferenceSets {
  readonly entity: ReadonlySet<string>;
  readonly area: ReadonlySet<string>;
  readonly device: ReadonlySet<string>;
  readonly floor: ReadonlySet<string>;
  readonly label: ReadonlySet<string>;
  readonly service: ReadonlySet<string>;
}

export async function rejectYamlCollision(
  session: HaSession,
  token: Secret,
  kind: ConfigKind,
  id: string
): Promise<void> {
  const states = await readHa(session, token, 'states');
  const matchingState = states.find(
    (state) =>
      state.entity_id.startsWith(`${kind}.`) &&
      entityConfigId(kind, state.entity_id, state.attributes) === id
  );
  let yamlEntityId = matchingState?.entity_id;
  if (
    yamlEntityId === undefined &&
    kind === 'script' &&
    states.some((state) => state.entity_id.startsWith('script.'))
  ) {
    const entries = await readHa(session, token, 'entityRegistry');
    const entry = entries.find(
      (item) =>
        item.entity_id.startsWith('script.') && item.platform === 'script' && item.unique_id === id
    );
    if (entry !== undefined && states.some((state) => state.entity_id === entry.entity_id)) {
      yamlEntityId = entry.entity_id;
    }
  }
  if (yamlEntityId !== undefined) {
    throw new ConflictError(
      `${kind} "${id}" is already defined in YAML as ${yamlEntityId}`,
      'Use a different config ID, or edit the existing definition in YAML.'
    );
  }
}

/** The ids a config may refer to: live entities and registry entries, plus `domain.service` names. */
export async function liveReferences(session: HaSession, token: Secret): Promise<ReferenceSets> {
  const read = haReader(session, token);
  const [current, entities, devices, areas, floors, labels, services] = await Promise.all([
    read('states'),
    read('entityRegistry'),
    read('deviceRegistry'),
    read('areaRegistry'),
    read('floorRegistry'),
    read('labelRegistry'),
    read('services')
  ]);
  return {
    entity: new Set([
      ...current.map((state) => state.entity_id),
      ...entities.map((entry) => entry.entity_id)
    ]),
    area: new Set(areas.map((area) => area.area_id)),
    device: new Set(devices.map((device) => device.id)),
    floor: new Set(floors.map((floor) => floor.floor_id)),
    label: new Set(labels.map((label) => label.label_id)),
    service: new Set(
      Object.entries(services).flatMap(([domain, definitions]) =>
        Object.keys(definitions).map((name) => `${domain}.${name}`)
      )
    )
  };
}

export const unknownRefs = (refs: readonly Reference[], sets: ReferenceSets): Reference[] =>
  refs.filter((ref) => !sets[ref.kind].has(ref.id));
