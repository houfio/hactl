import { type } from 'arktype';
import { redactState } from './redact.ts';

const nullableText = 'string | null';

/** Only the fields hactl reads; HA adds fields over time, so the rest is ignored. */
export const states = type({
  entity_id: 'string',
  state: 'string',
  attributes: 'Record<string, unknown>',
  last_changed: 'string'
}).array();

export const entityRegistry = type({
  entity_id: 'string',
  'name?': nullableText,
  'original_name?': nullableText,
  'platform?': 'string',
  'has_entity_name?': 'boolean',
  'device_id?': nullableText,
  'area_id?': nullableText,
  'labels?': 'string[]',
  'disabled_by?': nullableText,
  'hidden_by?': nullableText
}).array();

export const deviceRegistry = type({
  id: 'string',
  'name?': nullableText,
  'name_by_user?': nullableText,
  'manufacturer?': nullableText,
  'model?': nullableText,
  'area_id?': nullableText,
  'labels?': 'string[]',
  'disabled_by?': nullableText,
  'identifiers?': type(['string', 'string']).array()
}).array();

export const areaRegistry = type({
  area_id: 'string',
  name: 'string',
  'floor_id?': nullableText,
  'labels?': 'string[]'
}).array();

export const floorRegistry = type({
  floor_id: 'string',
  name: 'string',
  'level?': 'number | null',
  'aliases?': 'string[]',
  'icon?': nullableText
}).array();

export const labelRegistry = type({
  label_id: 'string',
  name: 'string',
  'description?': nullableText,
  'color?': nullableText,
  'icon?': nullableText
}).array();

const serviceField = type({
  'name?': nullableText,
  'description?': nullableText,
  'required?': 'boolean | null',
  'example?': 'unknown',
  'selector?': 'unknown'
});

const section = serviceField.and({ 'fields?': { '[string]': serviceField } });

const serviceDefinition = type({
  'name?': nullableText,
  'description?': nullableText,
  'target?': 'unknown',
  'response?': { optional: 'boolean' },
  // A section is a field that has `fields` of its own.
  'fields?': { '[string]': section }
});

export const services = type({ '[string]': { '[string]': serviceDefinition } });

export const translations = type({ resources: 'Record<string, string>' });

export interface ServiceField {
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

export interface Area {
  readonly id: string;
  readonly name: string;
  readonly floor?: string;
  readonly labels?: readonly string[];
}

export interface Floor {
  readonly id: string;
  readonly name: string;
  readonly level?: number;
  readonly aliases?: readonly string[];
  readonly icon?: string;
}

export interface Label {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly color?: string;
  readonly icon?: string;
}

export interface Device {
  readonly id: string;
  readonly name?: string;
  readonly area?: string;
  readonly manufacturer?: string;
  readonly model?: string;
  readonly integrations: readonly string[];
  readonly labels?: readonly string[];
  readonly disabled?: true;
}

export interface Entity {
  readonly id: string;
  readonly name?: string;
  readonly state?: string;
  readonly area?: string;
  readonly areaFrom?: 'entity' | 'device';
  readonly device?: string;
  readonly integration?: string;
  readonly labels?: readonly string[];
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly lastChanged?: string;
  readonly hidden?: true;
  readonly disabled?: true;
}

/** `T` with every field that may be `undefined` made optional instead. */
export type Compact<T> = {
  [K in keyof T as undefined extends T[K] ? never : K]: T[K];
} & { [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<T[K], undefined> };

/** Drops `undefined` and `null` fields, so absent values never reach the output. */
export function compact<T extends object>(value: T): Compact<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, field]) => field !== undefined && field !== null)
  ) as Compact<T>;
}

const byId = <T extends { readonly id: string }>(a: T, b: T) => a.id.localeCompare(b.id);
const text = (value: string | null | undefined) => value ?? undefined;
const flag = (value: string | null | undefined): true | undefined =>
  value === undefined || value === null ? undefined : true;

export function toAreas(registry: typeof areaRegistry.infer): Area[] {
  return registry
    .map((area) =>
      compact({
        id: area.area_id,
        name: area.name,
        floor: text(area.floor_id),
        labels: area.labels
      })
    )
    .sort(byId);
}

export function toFloors(registry: typeof floorRegistry.infer): Floor[] {
  return registry
    .map((floor) =>
      compact({
        id: floor.floor_id,
        name: floor.name,
        level: floor.level ?? undefined,
        aliases: floor.aliases,
        icon: text(floor.icon)
      })
    )
    .sort(byId);
}

export function toLabels(registry: typeof labelRegistry.infer): Label[] {
  return registry
    .map((label) =>
      compact({
        id: label.label_id,
        name: label.name,
        description: text(label.description),
        color: text(label.color),
        icon: text(label.icon)
      })
    )
    .sort(byId);
}

export function toDevices(registry: typeof deviceRegistry.infer): Device[] {
  return registry
    .map((device) =>
      compact({
        id: device.id,
        name: text(device.name_by_user) ?? text(device.name),
        area: text(device.area_id),
        manufacturer: text(device.manufacturer),
        model: text(device.model),
        integrations: [...new Set((device.identifiers ?? []).map(([domain]) => domain))].sort(),
        labels: device.labels,
        disabled: flag(device.disabled_by)
      })
    )
    .sort(byId);
}

/** Entities with a state, plus registry-only (disabled) ones when `all` is set. */
export function toEntities(
  current: typeof states.infer,
  registry: typeof entityRegistry.infer,
  devices: typeof deviceRegistry.infer,
  options: { readonly all: boolean }
): Entity[] {
  const stateOf = new Map(current.map((state) => [state.entity_id, state]));
  const entryOf = new Map(registry.map((entry) => [entry.entity_id, entry]));
  const deviceOf = new Map(devices.map((device) => [device.id, device]));
  const ids = new Set([...stateOf.keys(), ...(options.all ? entryOf.keys() : [])]);
  return [...ids]
    .map((id) => {
      const state = stateOf.get(id);
      const entry = entryOf.get(id);
      const device = text(entry?.device_id);
      const friendlyName = state?.attributes['friendly_name'];
      const owner = device === undefined ? undefined : deviceOf.get(device);
      const ownArea = text(entry?.area_id);
      const area = ownArea ?? text(owner?.area_id);
      const areaFrom: Entity['areaFrom'] =
        area === undefined ? undefined : ownArea === undefined ? 'device' : 'entity';
      return compact({
        id,
        // The entity's own short name: a device's main entity has none and takes the device's.
        name:
          text(entry?.name) ??
          text(entry?.original_name) ??
          (entry?.has_entity_name === true && owner !== undefined
            ? (text(owner.name_by_user) ?? text(owner.name))
            : undefined) ??
          (typeof friendlyName === 'string' ? friendlyName : undefined),
        state: state === undefined ? undefined : redactState(id, state.state, state.attributes),
        area,
        areaFrom,
        device,
        integration: entry?.platform,
        labels: entry?.labels,
        attributes: state?.attributes,
        lastChanged: state?.last_changed,
        hidden: flag(entry?.hidden_by),
        disabled: flag(entry?.disabled_by)
      });
    })
    .sort(byId);
}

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
          text(own) || texts[`${key}.${path}`] || undefined;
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
