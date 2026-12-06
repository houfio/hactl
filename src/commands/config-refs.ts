import { entityConfigId, type ConfigKind, type Reference } from '../config-store.ts';
import { ConflictError } from '../errors.ts';
import {
  areaRegistry,
  deviceRegistry,
  entityRegistry,
  floorRegistry,
  labelRegistry,
  services as serviceList,
  states as stateList
} from '../resources.ts';
import type { Secret } from '../secret.ts';
import type { HaSession } from '../ws.ts';
import { parseResult } from './get/read.ts';

interface ReferenceSets {
  readonly entity: ReadonlySet<string>;
  readonly area: ReadonlySet<string>;
  readonly device: ReadonlySet<string>;
  readonly floor: ReadonlySet<string>;
  readonly label: ReadonlySet<string>;
  readonly service: ReadonlySet<string>;
}

const registryReads = [
  'get_states',
  'config/entity_registry/list',
  'config/device_registry/list',
  'config/area_registry/list',
  'config/floor_registry/list',
  'config/label_registry/list',
  'get_services'
] as const;

export async function rejectYamlCollision(
  session: HaSession,
  token: Secret,
  kind: ConfigKind,
  id: string
): Promise<void> {
  const states = parseResult(stateList, await session.send('get_states'), 'get_states', token);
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
    const command = 'config/entity_registry/list';
    const entries = parseResult(entityRegistry, await session.send(command), command, token);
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
  const [current, entities, devices, areas, floors, labels, services] = await Promise.all(
    registryReads.map((command) => session.send(command))
  );
  return {
    entity: new Set([
      ...parseResult(stateList, current, 'get_states', token).map((state) => state.entity_id),
      ...parseResult(entityRegistry, entities, 'config/entity_registry/list', token).map(
        (entry) => entry.entity_id
      )
    ]),
    area: new Set(
      parseResult(areaRegistry, areas, 'config/area_registry/list', token).map(
        (area) => area.area_id
      )
    ),
    device: new Set(
      parseResult(deviceRegistry, devices, 'config/device_registry/list', token).map(
        (device) => device.id
      )
    ),
    floor: new Set(
      parseResult(floorRegistry, floors, 'config/floor_registry/list', token).map(
        (floor) => floor.floor_id
      )
    ),
    label: new Set(
      parseResult(labelRegistry, labels, 'config/label_registry/list', token).map(
        (label) => label.label_id
      )
    ),
    service: new Set(
      Object.entries(parseResult(serviceList, services, 'get_services', token)).flatMap(
        ([domain, definitions]) => Object.keys(definitions).map((name) => `${domain}.${name}`)
      )
    )
  };
}

export const unknownRefs = (refs: readonly Reference[], sets: ReferenceSets): Reference[] =>
  refs.filter((ref) => !sets[ref.kind].has(ref.id));
