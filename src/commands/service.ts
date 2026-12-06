import { type } from 'arktype';
import { HaCommandError, HaError, NotFoundError, UsageError } from '../errors.ts';
import type { Schema } from '../json-file.ts';
import {
  areaRegistry,
  deviceRegistry,
  entityRegistry,
  floorRegistry,
  labelRegistry,
  services,
  states as stateList
} from '../resources.ts';
import type { Secret } from '../secret.ts';
import type { HaSession } from '../ws.ts';
import { parseResult } from './get/read.ts';

const responseResult = type({ response: 'unknown' });

export interface ServiceId {
  readonly domain: string;
  readonly service: string;
}

function parseServiceId(input: string): ServiceId {
  const [, domain, service] = /^([a-z0-9_]+)\.([a-z0-9_]+)$/.exec(input) ?? [];
  if (domain === undefined || service === undefined) {
    throw new UsageError(`"${input}" is not a service ID like \`light.turn_on\``);
  }
  return { domain, service };
}

function parseData(input: string): Record<string, unknown> {
  let data: unknown;
  try {
    data = JSON.parse(input);
  } catch {
    data = undefined;
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new UsageError('--data must be a JSON object');
  }
  return data as Record<string, unknown>;
}

export interface ServiceFlags {
  readonly entity?: readonly string[];
  readonly area?: readonly string[];
  readonly device?: readonly string[];
  readonly floor?: readonly string[];
  readonly label?: readonly string[];
  readonly data?: Record<string, unknown>;
}

export function buildServiceData(flags: ServiceFlags): Record<string, unknown> {
  // HA takes `all` only as a plain string, never in a list.
  const entity = flags.entity?.length === 1 && flags.entity[0] === 'all' ? 'all' : flags.entity;
  const targets = {
    entity_id: entity,
    area_id: flags.area,
    device_id: flags.device,
    floor_id: flags.floor,
    label_id: flags.label
  };
  return {
    ...flags.data,
    ...Object.fromEntries(Object.entries(targets).filter(([, ids]) => ids !== undefined))
  };
}

export type Read = (command: string) => Promise<unknown>;

/** Sends each read once, so checks running side by side share its result. */
export function readOnce(session: HaSession): Read {
  const sent = new Map<string, Promise<unknown>>();
  return (command) => {
    let result = sent.get(command);
    if (result === undefined) {
      result = session.send(command);
      sent.set(command, result);
    }
    return result;
  };
}

/** Waits for all, then fails with the first failure in argument order, so the error doesn't depend on timing. */
export async function inOrder<T extends readonly unknown[]>(promises: {
  readonly [K in keyof T]: Promise<T[K]>;
}): Promise<T> {
  const settled = await Promise.allSettled(promises as unknown as readonly Promise<unknown>[]);
  const values: unknown[] = [];
  for (const result of settled) {
    if (result.status === 'rejected') {
      throw result.reason;
    }
    values.push(result.value);
  }
  return values as unknown as T;
}

/** Fails on a target flag HA would silently ignore. Ids in --data are not checked. */
export async function checkTargets(read: Read, flags: ServiceFlags, token: Secret): Promise<void> {
  const check = (kind: string, wanted: readonly string[], known: readonly string[]) => {
    const missing = wanted.find((id) => !known.includes(id));
    if (missing !== undefined) {
      throw new NotFoundError(`${kind} "${missing}" does not exist`);
    }
  };
  const list = async <T>(schema: Schema<T>, command: string) =>
    parseResult(schema, await read(command), command, token);
  const entities = (flags.entity ?? []).filter((id) => id !== 'all' && id !== 'none');
  const [states, areas, devices, floors, labels] = await inOrder([
    entities.length > 0 ? list(stateList, 'get_states') : Promise.resolve([]),
    flags.area !== undefined
      ? list(areaRegistry, 'config/area_registry/list')
      : Promise.resolve([]),
    flags.device !== undefined
      ? list(deviceRegistry, 'config/device_registry/list')
      : Promise.resolve([]),
    flags.floor !== undefined
      ? list(floorRegistry, 'config/floor_registry/list')
      : Promise.resolve([]),
    flags.label !== undefined
      ? list(labelRegistry, 'config/label_registry/list')
      : Promise.resolve([])
  ]);
  if (entities.length > 0) {
    const current = states.map((state) => state.entity_id);
    if (!entities.every((id) => current.includes(id))) {
      // Disabled entities have a registry entry but no state.
      const registry = await list(entityRegistry, 'config/entity_registry/list');
      check('entity', entities, [...current, ...registry.map((entry) => entry.entity_id)]);
    }
  }
  if (flags.area !== undefined) {
    check(
      'area',
      flags.area,
      areas.map((area) => area.area_id)
    );
  }
  if (flags.device !== undefined) {
    check(
      'device',
      flags.device,
      devices.map((device) => device.id)
    );
  }
  if (flags.floor !== undefined) {
    check(
      'floor',
      flags.floor,
      floors.map((floor) => floor.floor_id)
    );
  }
  if (flags.label !== undefined) {
    check(
      'label',
      flags.label,
      labels.map((label) => label.label_id)
    );
  }
}

export const strings = (value: unknown): string[] =>
  [value].flat().filter((item): item is string => typeof item === 'string');

const extractResult = type({ referenced_entities: 'string[]' });
const memberStates = type({ entity_id: 'string', attributes: 'Record<string, unknown>' }).array();
const targetKeys = ['entity_id', 'area_id', 'device_id', 'floor_id', 'label_id'] as const;

/** Entities covered by a target: named ids, extract_from_target references, and group/scene members. */
export async function targetedEntities(
  session: HaSession,
  read: Read,
  domain: string,
  data: Readonly<Record<string, unknown>>,
  token: Secret
): Promise<Set<string>> {
  const named = strings(data['entity_id']);
  const everything = named.includes('all');
  const ids = named.filter((id) => id !== 'all' && id !== 'none');
  const target = Object.fromEntries(
    targetKeys
      .map((key) => [key, key === 'entity_id' ? ids : strings(data[key])] as const)
      .filter(([, values]) => values.length > 0)
  );
  if (Object.keys(target).length === 0 && !everything) {
    return new Set();
  }
  const [extracted, states] = await Promise.all([
    Object.keys(target).length === 0
      ? { referenced_entities: [] }
      : session.send('extract_from_target', { target }),
    read('get_states')
  ]);
  const members = new Map(
    parseResult(memberStates, states, 'get_states', token).map((state) => [
      state.entity_id,
      strings(state.attributes['entity_id'])
    ])
  );
  const inDomain = (id: string) => domain === 'homeassistant' || id.startsWith(`${domain}.`);
  const targeted = new Set([
    ...ids,
    ...parseResult(
      extractResult,
      extracted,
      'extract_from_target',
      token
    ).referenced_entities.filter(inDomain),
    ...(everything ? [...members.keys()].filter(inDomain) : [])
  ]);
  // A set visits what is added while iterating, and adds nothing twice, so nesting and cycles end.
  for (const id of targeted) {
    members.get(id)?.forEach((member) => targeted.add(member));
  }
  return targeted;
}

export async function callForResponse(
  session: HaSession,
  { domain, service }: ServiceId,
  data: Readonly<Record<string, unknown>>,
  token: Secret
): Promise<unknown> {
  const reply = await session.send('call_service', {
    domain,
    service,
    service_data: data,
    return_response: true
  });
  return parseResult(responseResult, reply, 'call_service', token).response;
}

/** What HA says a service returns, or undefined when it does not list the service. */
export async function responseSupport(
  read: Read,
  { domain, service }: ServiceId,
  token: Secret
): Promise<'required' | 'optional' | 'none' | undefined> {
  const all = parseResult(services, await read('get_services'), 'get_services', token);
  // Own keys only: `constructor` is a valid service name.
  const inDomain = Object.hasOwn(all, domain) ? all[domain] : undefined;
  if (inDomain === undefined || !Object.hasOwn(inDomain, service)) {
    return undefined;
  }
  const response = inDomain[service]?.response;
  if (response === undefined) {
    return 'none';
  }
  return response.optional ? 'optional' : 'required';
}

export function explain({ domain, service }: ServiceId, error: Error): Error {
  if (!(error instanceof HaCommandError)) {
    return error;
  }
  const id = `${domain}.${service}`;
  if (error.translationKey === 'service_not_found') {
    return new NotFoundError(`service "${id}" does not exist`);
  }
  if (error.haCode === 'invalid_format') {
    return new HaError(error.message, `See \`hactl get services ${id}\` for its fields.`);
  }
  return error;
}

const targetFlag = (kind: string) =>
  ({
    kind: 'parsed',
    parse: String,
    variadic: true,
    optional: true,
    brief: `Target ${kind} ID, as \`hactl get\` prints it; repeatable`,
    placeholder: 'id'
  }) as const;

/** The target and data flags of every command that runs a service. */
export const serviceFlags = {
  entity: targetFlag('entity'),
  area: targetFlag('area'),
  device: targetFlag('device'),
  floor: targetFlag('floor'),
  label: targetFlag('label'),
  data: {
    kind: 'parsed',
    parse: parseData,
    optional: true,
    brief: 'Service fields as a JSON object',
    placeholder: 'json'
  }
} as const;

export const serviceParameter = {
  brief: 'Service ID in <domain>.<service> form',
  placeholder: 'service',
  parse: parseServiceId
} as const;
