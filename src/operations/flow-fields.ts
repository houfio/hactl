import { UsageError } from '../core/errors.ts';
import { isObject } from '../core/util.ts';
import { type FlowRef, identifier, unsupported } from '../ha/flow.ts';

type Mapping = Record<string, unknown>;
const credential =
  /(?:^|_)(?:password|passwd|secret|token|api_?key|private_key|credentials?|pin|otp)(?:_|$)/i;
const primitives = new Set([
  'string',
  'integer',
  'float',
  'boolean',
  'select',
  'multi_select',
  'constant',
  'positive_integer',
  'time',
  'date',
  'datetime'
]);
const selectors = new Set([
  'text',
  'number',
  'boolean',
  'select',
  'entity',
  'device',
  'area',
  'floor',
  'label',
  'target',
  'domain',
  'integration',
  'device_class',
  'state_class',
  'unit_of_measurement',
  'state',
  'attribute',
  'duration',
  'time',
  'date',
  'datetime',
  'country',
  'language',
  'location',
  'template',
  'action',
  'icon',
  'color_rgb',
  'color_temp',
  'color_mode',
  'theme',
  'condition',
  'trigger',
  'object',
  'timezone',
  'time_zone',
  'selector',
  'media',
  'addon',
  'assist_pipeline',
  'config_entry'
]);

function scalar(value: unknown) {
  return (
    typeof value === 'boolean' ||
    typeof value === 'number' ||
    (typeof value === 'string' && value.length <= 256 && !/\p{Cc}/u.test(value))
  );
}

function constraints(config: Mapping, ref: FlowRef, depth = 0): Mapping {
  if (depth > 4 || config['secret'] || config['type'] === 'password') throw unsupported(ref);
  const result: Mapping = {};
  for (const [key, value] of Object.entries(config)) {
    if (value == null) continue;
    if (key === 'options') {
      const choices = Array.isArray(value) ? value : isObject(value) ? Object.keys(value) : null;
      if (!choices || choices.length > 2048) throw unsupported(ref);
      result[key] = choices.map((item: unknown) => {
        const option = Array.isArray(item) ? item[0] : isObject(item) ? item['value'] : item;
        if (!scalar(option)) throw unsupported(ref);
        return option;
      });
    } else if (['filter', 'entity', 'device', 'target', 'context'].includes(key)) {
      const nested = (v: unknown) => {
        if (!isObject(v)) throw unsupported(ref);
        return constraints(v, ref, depth + 1);
      };
      result[key] = Array.isArray(value) ? value.map(nested) : nested(value);
    } else if (
      [
        'min',
        'max',
        'step',
        'mode',
        'multiple',
        'custom_value',
        'multiline',
        'type',
        'countries',
        'languages',
        'domain',
        'integration',
        'device_class',
        'supported_features',
        'include_entities',
        'exclude_entities',
        'unit_of_measurement',
        'filter_device_class',
        'allow_negative',
        'enable_day',
        'enable_millisecond',
        'min_length',
        'max_length',
        'required',
        'read_only'
      ].includes(key)
    ) {
      if (!(scalar(value) || (Array.isArray(value) && value.every(scalar)))) throw unsupported(ref);
      result[key] = value;
    }
  }
  return result;
}

function condition(raw: unknown, ref: FlowRef) {
  if (!isObject(raw) || !identifier(raw['field'])) throw unsupported(ref);
  const { field, operator = 'eq', value } = raw;
  if (operator === 'exists' || operator === 'not_exists') return { field, operator };
  if ((operator === 'eq' || operator === 'not_eq') && scalar(value))
    return { field, operator, value };
  if ((operator === 'in' || operator === 'not_in') && Array.isArray(value) && value.every(scalar))
    return { field, operator, value };
  throw unsupported(ref);
}

function visibility(raw: unknown, ref: FlowRef) {
  if (raw === undefined || typeof raw === 'boolean') return raw;
  return (Array.isArray(raw) ? raw : [raw]).map((item) => condition(item, ref));
}

type Field = {
  name: string;
  required: boolean;
  readOnly: boolean;
  visible: ReturnType<typeof visibility>;
} & (
  | { type: 'section'; fields: Field[] }
  | { type: 'value'; selector: Mapping; default?: unknown; suggested?: unknown }
);

function hint(value: unknown) {
  return value === null || typeof value === 'number' || typeof value === 'boolean'
    ? value
    : { withheld: true };
}

function fieldsFor(raw: unknown, ref: FlowRef, depth: number): Field[] {
  if (!Array.isArray(raw) || raw.length > 256 || depth > 8) throw unsupported(ref);
  const seen = new Set<string>();
  return raw.map((item: unknown) => {
    if (!isObject(item) || !identifier(item['name']) || seen.has(item['name']))
      throw unsupported(ref);
    const name = item['name'];
    seen.add(name);
    if (item['secret'] || credential.test(name) || item['type'] === 'password')
      throw unsupported(ref);
    const common = {
      name,
      required: item['required'] === true,
      visible: visibility(item['visible'], ref),
      readOnly: item['read_only'] === true
    };
    if (item['type'] === 'expandable') {
      return { ...common, type: 'section', fields: fieldsFor(item['schema'], ref, depth + 1) };
    }
    const selector = item['selector'];
    let kind = item['type'];
    let config = item;
    if (selector !== undefined) {
      if (!isObject(selector) || Object.keys(selector).length !== 1) throw unsupported(ref);
      const [key] = Object.keys(selector);
      if (!key || !selectors.has(key) || !isObject(selector[key])) throw unsupported(ref);
      kind = key;
      config = selector[key];
    } else if (typeof kind !== 'string' || !primitives.has(kind)) throw unsupported(ref);
    const description = item['description'];
    return {
      ...common,
      type: 'value',
      readOnly: common.readOnly || config['read_only'] === true,
      selector: { [String(kind)]: constraints(config, ref) },
      ...(Object.hasOwn(item, 'default') ? { default: hint(item['default']) } : {}),
      ...(isObject(description) && Object.hasOwn(description, 'suggested_value')
        ? { suggested: hint(description['suggested_value']) }
        : {})
    };
  });
}

export function formFields(raw: unknown, ref: FlowRef) {
  if ((JSON.stringify(raw)?.length ?? 0) > 262144) throw unsupported(ref);
  return fieldsFor(raw, ref, 0);
}

function visible(field: Field, values: Map<string, unknown>, ref: FlowRef) {
  if (!Array.isArray(field.visible)) return field.visible !== false;
  return field.visible.every(({ field: key, operator, value }) => {
    const actual = values.get(key);
    if (isObject(actual)) throw unsupported(ref);
    if (operator === 'exists' || operator === 'not_exists')
      return (actual != null && actual !== '') === (operator === 'exists');
    const match = Array.isArray(value) ? value.includes(actual) : actual === value;
    return operator === 'eq' || operator === 'in' ? match : !match;
  });
}

export function checkFields(fields: Field[], input: Mapping, ref: FlowRef) {
  const values = new Map(
    fields.map((f) => [
      f.name,
      Object.hasOwn(input, f.name) ? input[f.name] : f.type === 'value' ? f.default : undefined
    ])
  );
  // HA removes hidden values before evaluating dependent visibility conditions.
  const hidden = new Set<string>();
  let size;
  do {
    size = hidden.size;
    for (const f of fields) {
      if (!hidden.has(f.name) && !visible(f, values, ref)) {
        hidden.add(f.name);
        values.delete(f.name);
      }
    }
  } while (hidden.size !== size);
  for (const [name, value] of Object.entries(input)) {
    const field = fields.find((f) => f.name === name);
    if (!field || field.readOnly || hidden.has(name))
      throw new UsageError('Submit only visible, editable fields from the current form');
    if (field.type === 'section') {
      if (!isObject(value)) throw new UsageError('Form sections must be mappings');
      checkFields(field.fields, value, ref);
    }
  }
}
