import { type } from 'arktype';
import { redactState } from './redact.ts';

export const nullableText = 'string | null';

/** Only the fields hactl reads; HA adds fields over time, so the rest is ignored. */
export const states = type({
  entity_id: 'string',
  state: 'string',
  attributes: 'Record<string, unknown>',
  last_changed: 'string'
}).array();

export const entityRegistry = type({
  entity_id: 'string',
  'id?': 'string',
  'unique_id?': 'string',
  'name?': nullableText,
  'original_name?': nullableText,
  'platform?': 'string',
  'has_entity_name?': 'boolean',
  'device_id?': nullableText,
  'area_id?': nullableText,
  'labels?': 'string[]',
  // The registry stores null markers for computed-name placeholders inside aliases.
  'aliases?': '(string | null)[]',
  'icon?': nullableText,
  'entity_category?': nullableText,
  'disabled_by?': nullableText,
  'hidden_by?': nullableText,
  'config_entry_id?': nullableText,
  'modified_at?': 'number'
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
  'via_device_id?': nullableText,
  'entry_type?': nullableText,
  'config_entries?': 'string[]',
  'identifiers?': type(['string', 'string']).array(),
  'modified_at?': 'number'
}).array();

export const areaRegistry = type({
  area_id: 'string',
  name: 'string',
  'floor_id?': nullableText,
  'labels?': 'string[]',
  'aliases?': 'string[]',
  'icon?': nullableText,
  'modified_at?': 'number'
}).array();

export const floorRegistry = type({
  floor_id: 'string',
  name: 'string',
  'level?': 'number | null',
  'aliases?': 'string[]',
  'icon?': nullableText,
  'modified_at?': 'number'
}).array();

export const labelRegistry = type({
  label_id: 'string',
  name: 'string',
  'description?': nullableText,
  'color?': nullableText,
  'icon?': nullableText,
  'modified_at?': 'number'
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

/** HA adds fields over time; extra ones are ignored. */
export const configEntries = type({
  entry_id: 'string',
  domain: 'string',
  'title?': 'string',
  'state?': 'string',
  'reason?': nullableText,
  'source?': 'string',
  'supports_unload?': 'boolean | null',
  'supports_reconfigure?': 'boolean | null',
  'disabled_by?': nullableText
}).array();

const repairIssue = type({
  domain: 'string',
  issue_id: 'string',
  'severity?': 'string',
  'is_fixable?': 'boolean | null',
  'ignored?': 'boolean',
  'created?': 'string',
  'translation_key?': nullableText,
  'translation_placeholders?': 'Record<string, unknown> | null'
});

export const repairIssues = type({ issues: repairIssue.array() });

/** Which integrations offer diagnostics, per `diagnostics/list`. */
export const diagnosticsList = type({
  domain: 'string',
  handlers: { config_entry: 'boolean', device: 'boolean' }
}).array();

/** `config/entity_registry/get_entries`: entity id → extended entry, or null when absent. */
export const entityEntries = type({
  '[string]': type({ 'aliases?': '(string | null)[]' }).or('null')
});

/** `homeassistant/expose_entity/list`: entity id → assistant → exposed. */
export const exposedEntities = type({
  exposed_entities: { '[string]': { '[string]': 'boolean' } }
});

/** A blueprint HA loaded, or the error message when it could not. */
const blueprintEntry = type({
  metadata: {
    name: 'string',
    domain: 'string',
    'description?': 'string',
    'input?': { '[string]': 'unknown' },
    'source_url?': 'string',
    'author?': 'string'
  }
}).or({ error: 'string' });

/** `blueprint/list` for one domain: path → metadata or load error. */
export const blueprints = type({ '[string]': blueprintEntry });

export const relatedResult = type({ '[string]': 'string[]' });

export const coreConfig = type({ version: 'string', state: 'string' });

/** The standard reads' parsed result per name. */
export interface ReadResults {
  readonly states: typeof states.infer;
  readonly entityRegistry: typeof entityRegistry.infer;
  readonly deviceRegistry: typeof deviceRegistry.infer;
  readonly areaRegistry: typeof areaRegistry.infer;
  readonly floorRegistry: typeof floorRegistry.infer;
  readonly labelRegistry: typeof labelRegistry.infer;
  readonly services: typeof services.infer;
  readonly configEntries: typeof configEntries.infer;
  readonly repairIssues: typeof repairIssues.infer;
  readonly diagnostics: typeof diagnosticsList.infer;
  readonly coreConfig: typeof coreConfig.infer;
}

export type ReadName = keyof ReadResults;

interface ServiceField {
  readonly id: string;
  readonly name?: string;
  readonly description?: string;
  readonly required?: boolean;
  readonly example?: unknown;
  readonly selector?: unknown;
}

interface Service {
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
  readonly aliases?: readonly string[];
  readonly icon?: string;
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
  readonly via?: string;
  readonly entryType?: string;
}

export interface Integration {
  readonly id: string;
  readonly domain: string;
  readonly title?: string;
  readonly state?: string;
  readonly reason?: string;
  readonly disabled?: true;
  readonly source?: string;
  readonly supportsUnload?: boolean;
  readonly supportsReconfigure?: boolean;
}

export interface Repair {
  readonly id: string;
  readonly domain: string;
  readonly issueId: string;
  readonly severity?: string;
  readonly isFixable?: boolean;
  readonly ignored?: boolean;
  readonly created?: string;
  readonly translationKey?: string;
  readonly translationPlaceholders?: Readonly<Record<string, unknown>>;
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
  readonly aliases?: readonly string[];
  readonly icon?: string;
  readonly entityCategory?: string;
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly lastChanged?: string;
  readonly hidden?: true;
  readonly disabled?: true;
}

/** `T` with every field that may be `undefined` made optional instead. */
type Compact<T> = {
  [K in keyof T as undefined extends T[K] ? never : K]: T[K];
} & { [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<T[K], undefined> };

/** Drops `undefined` and `null` fields, so absent values never reach the output. */
export function compact<T extends object>(value: T): Compact<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, field]) => field !== undefined && field !== null)
  ) as Compact<T>;
}

const byId = <T extends { readonly id: string }>(a: T, b: T) => a.id.localeCompare(b.id);
const flag = (value: string | null | undefined): true | undefined =>
  value === undefined || value === null ? undefined : true;

export function toAreas(registry: typeof areaRegistry.infer): Area[] {
  return registry
    .map((area) =>
      compact({
        id: area.area_id,
        name: area.name,
        floor: area.floor_id ?? undefined,
        labels: area.labels,
        aliases: area.aliases,
        icon: area.icon ?? undefined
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
        icon: floor.icon ?? undefined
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
        description: label.description ?? undefined,
        color: label.color ?? undefined,
        icon: label.icon ?? undefined
      })
    )
    .sort(byId);
}

export function toDevices(registry: typeof deviceRegistry.infer): Device[] {
  return registry
    .map((device) =>
      compact({
        id: device.id,
        name: device.name_by_user ?? device.name ?? undefined,
        area: device.area_id ?? undefined,
        manufacturer: device.manufacturer ?? undefined,
        model: device.model ?? undefined,
        integrations: [...new Set((device.identifiers ?? []).map(([domain]) => domain))].sort(),
        labels: device.labels,
        disabled: flag(device.disabled_by),
        via: device.via_device_id ?? undefined,
        entryType: device.entry_type ?? undefined
      })
    )
    .sort(byId);
}

/**
 * Entities with a state, plus registry-only ones when `all` is set. The registry list
 * does not carry aliases, so callers with `aliases` (from get_entries) see them merged.
 */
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
        state: state === undefined ? undefined : redactState(id, state.state, state.attributes),
        area,
        areaFrom,
        device,
        integration: entry?.platform,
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

export function toIntegrations(entries: typeof configEntries.infer): Integration[] {
  return entries
    .map((entry) =>
      compact({
        id: entry.entry_id,
        domain: entry.domain,
        title: entry.title,
        state: entry.state,
        reason: entry.reason ?? undefined,
        disabled: flag(entry.disabled_by),
        source: entry.source,
        supportsUnload: entry.supports_unload ?? undefined,
        supportsReconfigure: entry.supports_reconfigure ?? undefined
      })
    )
    .sort(byId);
}

/** Not loaded and not user-disabled: an entry HA could not set up. */
export function isUnhealthyEntry(entry: (typeof configEntries.infer)[number]): boolean {
  return entry.state !== 'loaded' && entry.disabled_by !== 'user';
}

export function toRepairs(file: typeof repairIssues.infer): Repair[] {
  return file.issues
    .map((issue) =>
      compact({
        id: `${issue.domain}/${issue.issue_id}`,
        domain: issue.domain,
        issueId: issue.issue_id,
        severity: issue.severity,
        isFixable: issue.is_fixable ?? undefined,
        ignored: issue.ignored,
        created: issue.created,
        translationKey: issue.translation_key ?? undefined,
        translationPlaceholders: issue.translation_placeholders ?? undefined
      })
    )
    .sort(byId);
}

export interface ExposedEntity {
  readonly id: string;
  readonly assistants: readonly string[];
}

/** Only entities exposed to at least one assistant; the map's `true` values only. */
export function toExposedEntities(result: typeof exposedEntities.infer): ExposedEntity[] {
  return Object.entries(result.exposed_entities)
    .map(([id, assistants]) => ({
      id,
      assistants: Object.keys(assistants)
        .filter((assistant) => assistants[assistant] === true)
        .sort()
    }))
    .filter((entity) => entity.assistants.length > 0)
    .sort(byId);
}

export interface Blueprint {
  readonly id: string;
  readonly domain: string;
  readonly name?: string;
  readonly error?: string;
  readonly description?: string;
  readonly inputs?: Readonly<Record<string, unknown>>;
  readonly sourceUrl?: string;
  readonly author?: string;
}

/** One `blueprint/list` result, with ids as `<domain>/<path>`. */
export function toBlueprints(domain: string, result: typeof blueprints.infer): Blueprint[] {
  return Object.entries(result)
    .map(([path, entry]) => {
      const metadata = 'metadata' in entry ? entry.metadata : undefined;
      return compact({
        id: `${domain}/${path}`,
        domain,
        name: metadata?.name,
        error: 'error' in entry ? entry.error : undefined,
        description: metadata?.description,
        inputs: metadata?.input,
        sourceUrl: metadata?.source_url,
        author: metadata?.author
      });
    })
    .sort(byId);
}

export function toRelated(result: typeof relatedResult.infer): Record<string, readonly string[]> {
  return Object.fromEntries(
    Object.entries(result)
      .map(([kind, ids]) => [kind, [...ids].sort()] as const)
      .sort(([a], [b]) => a.localeCompare(b))
  );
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
