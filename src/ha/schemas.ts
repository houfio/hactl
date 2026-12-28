import { type } from 'arktype';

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
  'temperature_entity_id?': nullableText,
  'humidity_entity_id?': nullableText,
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

export const serviceField = type({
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
  'supports_options?': 'boolean | null',
  'supports_unload?': 'boolean | null',
  'supports_reconfigure?': 'boolean | null',
  'disabled_by?': nullableText
}).array();

export const manifests = type({ domain: 'string', 'integration_type?': 'string' }).array();
export const entitySources = type({ '[string]': { 'domain?': 'string' } });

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

const mediaItem = type({
  media_content_id: 'string',
  'title?': nullableText,
  'media_class?': nullableText,
  'can_play?': 'boolean',
  'can_expand?': 'boolean',
  'thumbnail?': nullableText
});
export const mediaFolder = mediaItem.and({
  'children?': mediaItem.array().or('null'),
  'not_shown?': 'number'
});
export const resolvedMedia = type({ url: 'string', mime_type: 'string' });

export const relatedResult = type({ '[string]': 'string[]' });

export const diagnosticsList = type({
  domain: 'string',
  handlers: { config_entry: 'boolean', device: 'boolean' }
}).array();

export const coreConfig = type({ version: 'string', state: 'string' });
export const recoveryConfig = type({ 'recovery_mode?': 'boolean' });
export const dashboardList = type({
  'id?': 'string',
  url_path: 'string',
  mode: "'storage' | 'yaml'",
  'title?': 'string | null',
  'icon?': 'string',
  'require_admin?': 'boolean',
  'show_in_sidebar?': 'boolean'
}).array();
export const panels = type({ '[string]': 'unknown' });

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
  readonly helperEntries: typeof configEntries.infer;
  readonly manifests: typeof manifests.infer;
  readonly entitySources: typeof entitySources.infer;
  readonly repairIssues: typeof repairIssues.infer;
  readonly diagnostics: typeof diagnosticsList.infer;
  readonly coreConfig: typeof coreConfig.infer;
  readonly recoveryConfig: typeof recoveryConfig.infer;
  readonly dashboardList: typeof dashboardList.infer;
  readonly panels: typeof panels.infer;
}

export type ReadName = keyof ReadResults;
