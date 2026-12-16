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

type Scalar = string | number | boolean;

function scalar(value: unknown): value is Scalar {
  return (
    typeof value === 'boolean' ||
    typeof value === 'number' ||
    (typeof value === 'string' && value.length <= 256 && !/\p{Cc}/u.test(value))
  );
}

const nestedKeys = new Set(['filter', 'entity', 'device', 'target', 'context']);
const scalarKeys = new Set([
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
]);

function options(raw: unknown, ref: FlowRef): Scalar[] {
  const choices = Array.isArray(raw) ? raw : isObject(raw) ? Object.keys(raw) : null;
  if (!choices || choices.length > 2048) throw unsupported(ref);
  return choices.map((item: unknown) => {
    const option = Array.isArray(item) ? item[0] : isObject(item) ? item['value'] : item;
    if (!scalar(option)) throw unsupported(ref);
    return option;
  });
}

function constraints(config: unknown, ref: FlowRef, depth = 0): Mapping {
  if (depth > 4 || !isObject(config) || config['secret'] || config['type'] === 'password')
    throw unsupported(ref);
  const result: Mapping = {};
  for (const [key, value] of Object.entries(config)) {
    if (value == null) continue;
    if (key === 'options') {
      result[key] = options(value, ref);
    } else if (nestedKeys.has(key)) {
      const nested = (v: unknown) => constraints(v, ref, depth + 1);
      result[key] = Array.isArray(value) ? value.map(nested) : nested(value);
    } else if (scalarKeys.has(key)) {
      if (!(scalar(value) || (Array.isArray(value) && value.every(scalar)))) throw unsupported(ref);
      result[key] = value;
    }
  }
  return result;
}

type Condition = { field: string } & (
  | { operator: 'exists' | 'not_exists' }
  | { operator: 'eq' | 'not_eq'; value: Scalar }
  | { operator: 'in' | 'not_in'; value: Scalar[] }
);

function condition(raw: unknown, ref: FlowRef): Condition {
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
  | { type: 'value'; selector: Record<string, Mapping>; default?: Hint; suggested?: Hint }
);

type Hint = null | number | boolean | { withheld: true };

function hint(value: unknown): Hint {
  return value === null || typeof value === 'number' || typeof value === 'boolean'
    ? value
    : { withheld: true };
}

function selectorFor(item: Mapping, ref: FlowRef) {
  const { selector, type } = item;
  if (selector === undefined) {
    if (typeof type !== 'string' || !primitives.has(type)) throw unsupported(ref);
    return { kind: type, config: item };
  }
  if (!isObject(selector)) throw unsupported(ref);
  const [kind, extra] = Object.keys(selector);
  if (!kind || extra !== undefined || !selectors.has(kind) || !isObject(selector[kind]))
    throw unsupported(ref);
  return { kind, config: selector[kind] };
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
    const { kind, config } = selectorFor(item, ref);
    const description = item['description'];
    return {
      ...common,
      type: 'value',
      readOnly: common.readOnly || config['read_only'] === true,
      selector: { [kind]: constraints(config, ref) },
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

type CurrentField = { field: Field; value: unknown };

function visible(field: Field, current: ReadonlyMap<string, CurrentField>, ref: FlowRef) {
  if (!Array.isArray(field.visible)) return field.visible !== false;
  return field.visible.every((rule) => {
    const actual = current.get(rule.field)?.value;
    if (isObject(actual)) throw unsupported(ref);
    switch (rule.operator) {
      case 'exists':
      case 'not_exists':
        return (actual != null && actual !== '') === (rule.operator === 'exists');
      case 'eq':
      case 'not_eq':
        return (actual === rule.value) === (rule.operator === 'eq');
      case 'in':
      case 'not_in':
        return rule.value.some((value) => value === actual) === (rule.operator === 'in');
    }
  });
}

export function checkFields(fields: Field[], input: Mapping, ref: FlowRef) {
  const current = new Map<string, CurrentField>();
  for (const field of fields) {
    const fallback = field.type === 'value' ? field.default : undefined;
    current.set(field.name, {
      field,
      value: Object.hasOwn(input, field.name) ? input[field.name] : fallback
    });
  }
  // HA removes hidden values before evaluating dependent visibility conditions.
  let size;
  do {
    size = current.size;
    for (const [name, { field }] of current) {
      if (!visible(field, current, ref)) current.delete(name);
    }
  } while (current.size !== size);
  for (const [name, value] of Object.entries(input)) {
    const field = current.get(name)?.field;
    if (!field || field.readOnly)
      throw new UsageError('Submit only visible, editable fields from the current form');
    if (field.type === 'section') {
      if (!isObject(value)) throw new UsageError('Form sections must be mappings');
      checkFields(field.fields, value, ref);
    }
  }
}
