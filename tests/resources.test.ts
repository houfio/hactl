import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type } from 'arktype';
import type { Schema } from '../src/json-file.ts';
import {
  areaRegistry,
  deviceRegistry,
  entityRegistry,
  services,
  states,
  toAreas,
  toDevices,
  toEntities,
  toServices
} from '../src/resources.ts';
import { haFixtures } from './helpers.ts';

const fixtures = await haFixtures();
const parse = <T>(schema: Schema<T>, data: unknown): T => {
  const result = schema(data);
  assert.ok(!(result instanceof type.errors), String(result));
  return result as T;
};
const current = parse(states, fixtures['get_states']);
const entities = parse(entityRegistry, fixtures['config/entity_registry/list']);
const devices = parse(deviceRegistry, fixtures['config/device_registry/list']);
const areas = parse(areaRegistry, fixtures['config/area_registry/list']);
const entity = (id: string, all = false) =>
  toEntities(current, entities, devices, { all }).find((item) => item.id === id);

test('the schemas reject a registry entry without its id', () => {
  assert.equal(areaRegistry([{ name: 'x' }]) instanceof type.errors, true);
  assert.equal(entityRegistry([{ name: 'x' }]) instanceof type.errors, true);
});

test('areas: id, name and floor when set, sorted by id', () => {
  assert.deepEqual(toAreas(areas), [
    { id: 'hall', name: 'Hall', floor: 'ground', labels: [] },
    { id: 'kitchen', name: 'Kitchen', labels: [] },
    { id: 'living', name: 'Living room', floor: 'ground', labels: [] }
  ]);
});

test("devices: the user's name wins, integrations are unique and sorted, empty fields left out", () => {
  assert.deepEqual(toDevices(devices), [
    {
      id: 'dev-kitchen',
      name: 'Kitchen ceiling',
      area: 'kitchen',
      manufacturer: 'Signify',
      model: 'LCA001',
      integrations: ['hue'],
      labels: []
    },
    { id: 'dev-plug', name: 'Desk plug', integrations: ['matter'], labels: [] }
  ]);
});

test("an entity without its own area takes its device's area", () => {
  assert.equal(entity('light.kitchen')?.area, 'kitchen');
});

test("an entity's own area wins over its device's", () => {
  assert.equal(entity('sensor.hall_temp')?.area, 'hall');
});

test("the name is the entity's own short name, not friendly_name", () => {
  assert.equal(entity('sensor.hall_temp')?.name, 'Hall temperature');
  assert.equal(entity('light.kitchen')?.name, 'Ceiling');
});

test("a device's main entity takes the device's name", () => {
  assert.equal(entity('switch.hidden_plug')?.name, 'Desk plug');
});

test('an entity without a registry entry falls back to friendly_name', () => {
  assert.equal(entity('sensor.yaml_only')?.name, 'YAML only');
});

test('an entity without a state is named by the registry', () => {
  assert.equal(entity('sensor.unused', true)?.name, 'Signal strength');
});

test('a YAML-only entity has state and attributes but no registry fields', () => {
  assert.deepEqual(entity('sensor.yaml_only'), {
    id: 'sensor.yaml_only',
    name: 'YAML only',
    state: '42',
    attributes: { friendly_name: 'YAML only' },
    lastChanged: '2026-12-01T12:00:00.000000+00:00'
  });
});

test('a full entity carries device, integration, labels and attributes', () => {
  assert.deepEqual(entity('light.kitchen'), {
    id: 'light.kitchen',
    name: 'Ceiling',
    state: 'on',
    area: 'kitchen',
    areaFrom: 'device',
    device: 'dev-kitchen',
    integration: 'hue',
    labels: ['lights'],
    attributes: { brightness: 180, color_mode: 'brightness', friendly_name: 'Kitchen ceiling' },
    lastChanged: '2026-12-01T14:02:11.000000+00:00'
  });
});

test('hidden entities are listed and marked; disabled ones only with all', () => {
  assert.equal(entity('switch.hidden_plug')?.hidden, true);
  assert.equal(entity('sensor.unused'), undefined);
  const unused = entity('sensor.unused', true);
  assert.equal(unused?.disabled, true);
  assert.equal(unused?.state, undefined);
});

test('entities are sorted by id', () => {
  assert.deepEqual(
    toEntities(current, entities, devices, { all: true }).map((item) => item.id),
    [
      'automation.hall_light',
      'automation.legacy',
      'light.kitchen',
      'script.notify_all',
      'sensor.hall_temp',
      'sensor.unused',
      'sensor.yaml_only',
      'switch.hidden_plug'
    ]
  );
});

test('services: flat ids, sorted fields lifted out of sections, absent fields left out', () => {
  const found = toServices(parse(services, fixtures['get_services']));
  assert.deepEqual(found, [
    { id: 'light.turn_off', fields: [] },
    {
      id: 'light.turn_on',
      name: 'Turn on',
      target: true,
      fields: [
        { id: 'brightness', name: 'Brightness', required: true },
        { id: 'flash', required: false, selector: { select: {} } },
        { id: 'transition', example: 2, selector: { number: { min: 0, max: 300 } } }
      ]
    },
    {
      id: 'weather.get_forecasts',
      name: 'Get forecasts',
      description: 'Get the forecast.',
      response: 'required',
      fields: []
    }
  ]);
  const optional = toServices({ script: { run: { response: { optional: true } } } });
  assert.equal(optional[0]?.response, 'optional');
});
