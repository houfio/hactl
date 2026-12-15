import { type } from 'arktype';
import { NotFoundError, UsageError, HaCommandError } from '../core/errors.ts';
import { filterFlag, type ListFlags } from '../core/list.ts';
import { strings, compact, byId } from '../core/util.ts';
import { parseResult, type HaReader } from '../ha/http.ts';
import type { serviceField } from '../ha/schemas.ts';
import { type services, translations } from '../ha/schemas.ts';
import type { HaSession } from '../ha/websocket.ts';
import { type KindDefinition, defineKind } from './kind.ts';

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
export async function checkTargets(read: HaReader, flags: ServiceFlags): Promise<void> {
  const registries = [
    ['area', flags.area, 'areaRegistry', 'area_id'],
    ['device', flags.device, 'deviceRegistry', 'id'],
    ['floor', flags.floor, 'floorRegistry', 'floor_id'],
    ['label', flags.label, 'labelRegistry', 'label_id']
  ] as const;
  const entities = (flags.entity ?? []).filter((id) => id !== 'all' && id !== 'none');
  const [states, ...lists] = await inOrder([
    entities.length > 0 ? read('states') : Promise.resolve([]),
    ...registries.map(([, wanted, name]) =>
      wanted === undefined ? Promise.resolve([]) : read(name)
    )
  ]);
  const check = (kind: string, wanted: readonly string[], known: readonly string[]) => {
    const missing = wanted.find((id) => !known.includes(id));
    if (missing !== undefined) {
      throw new NotFoundError(`${kind} "${missing}" does not exist`);
    }
  };
  if (entities.length > 0) {
    const current = states.map((state) => state.entity_id);
    if (!entities.every((id) => current.includes(id))) {
      // Disabled entities have a registry entry but no state.
      const registry = await read('entityRegistry');
      check('entity', entities, [...current, ...registry.map((entry) => entry.entity_id)]);
    }
  }
  registries.forEach(([kind, wanted, , key], index) => {
    if (wanted !== undefined) {
      check(
        kind,
        wanted,
        lists[index]!.map((record) => (record as Record<string, unknown>)[key] as string)
      );
    }
  });
}

const extractResult = type({ referenced_entities: 'string[]' });
const targetKeys = ['entity_id', 'area_id', 'device_id', 'floor_id', 'label_id'] as const;

/** Entities covered by a target: named ids, extract_from_target references, and group/scene members. */
export async function targetedEntities(
  session: HaSession,
  read: HaReader,
  domain: string,
  data: Readonly<Record<string, unknown>>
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
    read('states')
  ]);
  const members = new Map(
    states.map((state) => [state.entity_id, strings(state.attributes['entity_id'])])
  );
  const inDomain = (id: string) => domain === 'homeassistant' || id.startsWith(`${domain}.`);
  const targeted = new Set([
    ...ids,
    ...parseResult(extractResult, extracted, 'extract_from_target').referenced_entities.filter(
      inDomain
    ),
    ...(everything ? [...members.keys()].filter(inDomain) : [])
  ]);
  // A set visits what is added while iterating, and adds nothing twice, so nesting and cycles end.
  for (const id of targeted) {
    members.get(id)?.forEach((member) => targeted.add(member));
  }
  return targeted;
}

/** What HA says a service returns, or undefined when it does not list the service. */
export async function responseSupport(
  read: HaReader,
  { domain, service }: ServiceId
): Promise<'required' | 'optional' | 'none' | undefined> {
  const all: typeof services.infer = await read('services');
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

const targetFlag = (kind: string) =>
  ({
    kind: 'parsed',
    parse: String,
    variadic: true,
    optional: true,
    brief: `Target ${kind} ID (repeatable)`,
    placeholder: 'id'
  }) as const;

interface ServiceField {
  readonly id: string;
  readonly name?: string;
  readonly description?: string;
  readonly required?: boolean;
  readonly example?: unknown;
  readonly selector?: unknown;
}

export interface Service {
  readonly id: string;
  readonly name?: string;
  readonly description?: string;
  readonly target?: true;
  readonly response?: 'optional' | 'required';
  readonly fields: readonly ServiceField[];
}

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

/** `texts` holds HA's translations, which carry the names the registry mostly lacks. */
export function toServices(
  registry: typeof services.infer,
  texts: Readonly<Record<string, string>> = {}
): Service[] {
  return Object.entries(registry)
    .flatMap(([domain, entries]) =>
      Object.entries(entries).map(([name, service]) => {
        const fields = Object.entries(service.fields ?? {}).flatMap(
          ([id, field]): [string, typeof serviceField.infer][] =>
            field.fields === undefined ? [[id, field]] : Object.entries(field.fields)
        );
        const response: Service['response'] =
          service.response === undefined
            ? undefined
            : service.response.optional
              ? 'optional'
              : 'required';
        const key = `component.${domain}.services.${name}`;
        const labelled = (own: string | null | undefined, path: string) =>
          (own ?? undefined) || texts[`${key}.${path}`] || undefined;
        return compact({
          id: `${domain}.${name}`,
          name: labelled(service.name, 'name'),
          description: labelled(service.description, 'description'),
          target: service.target === undefined || service.target === null ? undefined : true,
          response,
          fields: fields
            .map(([id, field]) =>
              compact({
                id,
                name: labelled(field.name, `fields.${id}.name`),
                description: labelled(field.description, `fields.${id}.description`),
                required: field.required ?? undefined,
                example: field.example,
                selector: field.selector
              })
            )
            .sort(byId)
        } as const);
      })
    )
    .sort(byId);
}

const translationCommand = 'frontend/get_translations';

/** Empty when HA runs without the frontend. */
export async function serviceTexts(session: HaSession): Promise<Record<string, string>> {
  try {
    const result = await session.send(translationCommand, { language: 'en', category: 'services' });
    return parseResult(translations, result, translationCommand).resources;
  } catch (error) {
    if (error instanceof HaCommandError) {
      return {};
    }
    throw error;
  }
}

interface ServiceListFlags extends ListFlags {
  readonly domain?: string;
}

const serviceShape = /^[a-z0-9_]+\.[a-z0-9_]+$/;

export const service = defineKind({
  name: 'service' as const,
  plural: 'services',
  get: {
    brief: 'List services, or show one with its fields',
    help: `The service ID is <domain>.<service>, as used by \`hactl call\`.
Prints a JSON array sorted by "id", or [] if none match. Each item has "id" plus "name"
and "description" when available. With an ID, prints one object or fails with not_found.
hactl requests English translations for missing names and descriptions.

A service ID adds:
  "target"    true when Home Assistant declares a target. Omitted otherwise
  "response"  when it returns data: required (printed automatically) or optional
              (\`hactl call --response\`)
  "fields"    the keys --data takes: "id", "name", "description", "required", "example"
              and "selector" (the type and limits of the value). Sorted by field ID.
              Missing field metadata is omitted. No fields gives [].

--limit caps the sorted list. --count prints {"count": n} for all matches. Neither can be
used with an ID, and they cannot be combined.

  hactl get services --domain light
  hactl get services light.turn_on`,
    idBrief: 'Service ID in <domain>.<service> form',
    flags: {
      domain: filterFlag('Only services in this domain, e.g. light', 'domain')
    },
    list: async (env, flags, id) => {
      const [result, texts] = await Promise.all([env.read('services'), serviceTexts(env.session)]);
      const all = toServices(result, texts);
      if (id !== undefined && all.some((item) => item.id.startsWith(`${id}.`))) {
        throw new NotFoundError(
          `service "${id}" does not exist`,
          `List this domain with \`hactl get services --domain ${id}\`.`
        );
      }
      return all.filter(
        (item) => flags.domain === undefined || item.id.startsWith(`${flags.domain}.`)
      );
    },
    summary: ['id', 'name', 'description']
  },
  reference: {
    keys: ['action', 'service'],
    accepts: (id) => serviceShape.test(id),
    ids: async (env) =>
      new Set(
        Object.entries(await env.read('services')).flatMap(([domain, definitions]) =>
          Object.keys(definitions).map((name) => `${domain}.${name}`)
        )
      )
  },
  async search(env) {
    const texts = await serviceTexts(env.session);
    return toServices(await env.read('services'), texts).map((item) => ({
      id: item.id,
      name: item.name,
      texts: [item.description]
    }));
  }
} satisfies KindDefinition<ServiceListFlags, Service>);
