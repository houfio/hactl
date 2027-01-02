import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type } from 'arktype';
import {
  areaRegistry,
  deviceRegistry,
  entityRegistry,
  services,
  states
} from '../../src/ha/schemas.ts';
import { toAreas } from '../../src/kinds/area.ts';
import { toDevices } from '../../src/kinds/device.ts';
import { toEntities } from '../../src/kinds/entity.ts';
import { toServices } from '../../src/kinds/service.ts';
import type { Schema } from '../../src/local/json-file.ts';
import { haFixtures, setup as baseSetup } from './helpers.ts';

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

test('areas: id, name and floor when set, sorted by id', () => {
  assert.deepEqual(toAreas(areas), [
    { id: 'hall', name: 'Hall', floor: 'ground', labels: [], aliases: [] },
    { id: 'kitchen', name: 'Kitchen', labels: [], aliases: [] },
    { id: 'living', name: 'Living room', floor: 'ground', labels: [], aliases: [] }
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

test('an entity without a state is named by the registry', () => {
  assert.equal(entity('sensor.unused', true)?.name, 'Signal strength');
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
    configEntry: 'c1',
    labels: ['lights'],
    attributes: { brightness: 180, color_mode: 'brightness', friendly_name: 'Kitchen ceiling' },
    lastChanged: '2026-12-01T14:02:11.000000+00:00'
  });
});

test('hidden entities are listed and marked; disabled ones only with all', () => {
  assert.equal(entity('switch.hidden_plug')?.hidden, true);
  assert.equal(entity('sensor.unused'), undefined);
  const unused = entity('sensor.unused', true);
  assert.equal(unused?.disabled, 'integration');
  assert.equal(unused?.state, undefined);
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

async function setup() {
  const { ha, ssh, run } = await baseSetup();
  ha.results = { ...fixtures };
  const get = (...args: string[]) => run(['get', ...args]);
  return { get, ha, ssh };
}

const ids = (result: { json: () => unknown }) =>
  (result.json() as { id: string }[]).map((item) => item.id);

test('get service lists summaries and filters by domain, without any SSH call', async () => {
  const { get, ssh } = await setup();
  assert.deepEqual(
    ids(await get('service')),
    ['light.turn_on', 'light.turn_off', 'weather.get_forecasts'].sort()
  );
  assert.deepEqual((await get('service', '--domain', 'weather')).json(), [
    { id: 'weather.get_forecasts', name: 'Get forecasts', description: 'Get the forecast.' }
  ]);
  assert.deepEqual((await get('service', '--domain', 'foo')).json(), []);
  assert.equal(ssh.calls.length, 0);
});

test('get service <id> shows one service with its fields', async () => {
  const { get } = await setup();
  const result = (await get('service', 'weather.get_forecasts')).json() as { response: string };
  assert.equal(result.response, 'required');
  assert.equal(
    (await get('service', 'light.nope')).stderr,
    'not_found: service "light.nope" does not exist\n'
  );
});

test('an unknown id fails with not_found and prints nothing', async () => {
  const { get } = await setup();
  const result = await get('entity', 'light.nope');
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'not_found: entity "light.nope" does not exist\n');
});

test('get device lists summaries, filters by area, and shows one in full', async () => {
  const { get } = await setup();
  assert.deepEqual((await get('device')).json(), [
    {
      id: 'dev-kitchen',
      name: 'Kitchen ceiling',
      area: 'kitchen',
      manufacturer: 'Signify',
      model: 'LCA001',
      integrations: ['hue']
    },
    { id: 'dev-plug', name: 'Desk plug', integrations: ['matter'] }
  ]);
  assert.deepEqual(ids(await get('device', '--area', 'kitchen')), ['dev-kitchen']);
  assert.deepEqual((await get('device', 'dev-plug')).json(), {
    id: 'dev-plug',
    name: 'Desk plug',
    integrations: ['matter'],
    labels: []
  });
});

test('get entity lists entities with a state as summaries', async () => {
  const { get } = await setup();
  const result = await get('entity');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    { id: 'automation.hall_light', name: 'Hall light', state: 'on', integration: 'automation' },
    { id: 'automation.legacy', name: 'Legacy', state: 'on' },
    {
      id: 'light.kitchen',
      name: 'Ceiling',
      state: 'on',
      area: 'kitchen',
      areaFrom: 'device',
      device: 'dev-kitchen',
      integration: 'hue'
    },
    { id: 'script.notify_all', name: 'Notify all', state: 'off', integration: 'script' },
    {
      id: 'sensor.hall_temp',
      name: 'Hall temperature',
      state: '19.5',
      area: 'hall',
      areaFrom: 'entity',
      device: 'dev-kitchen',
      integration: 'hue'
    },
    { id: 'sensor.yaml_only', name: 'YAML only', state: '42' },
    {
      id: 'switch.hidden_plug',
      name: 'Desk plug',
      state: 'off',
      device: 'dev-plug',
      integration: 'matter'
    }
  ]);
});

test('get entity filters by domain, area and device, combined', async () => {
  const { get } = await setup();
  assert.deepEqual(ids(await get('entity', '--domain', 'sensor')), [
    'sensor.hall_temp',
    'sensor.yaml_only'
  ]);
  assert.deepEqual(ids(await get('entity', '--area', 'kitchen')), ['light.kitchen']);
  assert.deepEqual(ids(await get('entity', '--device', 'dev-kitchen')), [
    'light.kitchen',
    'sensor.hall_temp'
  ]);
  assert.deepEqual(ids(await get('entity', '--domain', 'light', '--area', 'hall')), []);
});

test('a filter value that does not exist fails with not_found', async () => {
  const { get } = await setup();
  const cases = [
    [['entity', '--area', 'foo'], 'area "foo" does not exist'],
    [['entity', '--device', 'foo'], 'device "foo" does not exist'],
    [['device', '--area', 'foo'], 'area "foo" does not exist']
  ] as const;
  await Promise.all(
    cases.map(async ([args, message]) => {
      const result = await get(...args);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, `not_found: ${message}\n`);
    })
  );
  assert.deepEqual((await get('device', '--area', 'hall')).json(), []);
  assert.deepEqual((await get('entity', '--domain', 'foo')).json(), []);
});

test('get entity <id> shows a disabled entity in full', async () => {
  const { get } = await setup();
  assert.deepEqual((await get('entity', 'sensor.unused')).json(), {
    id: 'sensor.unused',
    name: 'Signal strength',
    device: 'dev-plug',
    integration: 'matter',
    configEntry: 'c3',
    labels: [],
    entityCategory: 'diagnostic',
    disabled: 'integration'
  });
});

test('get says what disabled or hid an item, and its document only holds its own setting', async () => {
  const { run, store } = await baseSetup();
  const get = (...args: string[]) => run(['get', ...args]);
  const plug = store.entities.find((e) => e['entity_id'] === 'switch.hidden_plug')!;
  const device = store.devices.find((d) => d['id'] === 'dev-plug')!;
  const cases = [
    [null, undefined, false],
    ['user', true, true],
    ['integration', 'integration', 'integration'],
    ['hass', 'integration', 'integration'],
    ['device', 'device', false],
    ['config_entry', 'config_entry', false]
  ] as const;
  /* eslint-disable no-await-in-loop -- One mutable instance. */
  for (const [source, shown, own] of cases) {
    plug['disabled_by'] = device['disabled_by'] = source;
    for (const [kind, id] of [
      ['entity', 'switch.hidden_plug'],
      ['device', 'dev-plug']
    ] as const) {
      const read = async (...args: string[]) =>
        (await get(kind, id, ...args)).json() as { disabled?: unknown };
      assert.equal((await read()).disabled, shown);
      assert.equal((await read('--config')).disabled, own);
    }
  }
  plug['hidden_by'] = 'integration';
  /* eslint-enable no-await-in-loop */
  assert.partialDeepStrictEqual((await get('entity', 'switch.hidden_plug')).json(), {
    hidden: 'integration'
  });
});

test('get device carries via and entryType when set, and drops them when absent', async () => {
  const { get, ha } = await setup();
  ha.results['config/device_registry/list'] = (
    ha.results['config/device_registry/list'] as { id: string }[]
  ).map((device) =>
    device.id === 'dev-plug'
      ? Object.assign({}, device, { via_device_id: 'dev-kitchen', entry_type: 'service' })
      : device
  );
  const list = (await get('device')).json() as Record<string, unknown>[];
  const plug = list.find((device) => device['id'] === 'dev-plug')!;
  assert.equal(plug['via'], 'dev-kitchen');
  assert.equal(plug['entryType'], 'service');
  const kitchen = list.find((device) => device['id'] === 'dev-kitchen')!;
  assert.equal('via' in kitchen, false);
  assert.equal('entryType' in kitchen, false);
});

test('get area <id> adds aliases and icon when set', async () => {
  const { get, ha } = await setup();
  ha.results['config/area_registry/list'] = (
    ha.results['config/area_registry/list'] as { area_id: string }[]
  ).map((area) =>
    area.area_id === 'kitchen'
      ? Object.assign({}, area, { aliases: ['cook'], icon: 'mdi:silverware' })
      : area
  );
  assert.deepEqual((await get('area', 'kitchen')).json(), {
    id: 'kitchen',
    name: 'Kitchen',
    labels: [],
    aliases: ['cook'],
    icon: 'mdi:silverware'
  });
});

test('get service takes missing names and descriptions from the translations', async () => {
  const { get, ha } = await setup();
  const key = 'component.light.services.turn_on';
  ha.results['frontend/get_translations'] = {
    resources: {
      [`${key}.description`]: 'Turns on lights.',
      [`${key}.fields.flash.name`]: 'Flash',
      [`${key}.fields.brightness.name`]: 'Other'
    }
  };
  const service = (await get('service', 'light.turn_on')).json() as {
    description: string;
    fields: { id: string; name?: string }[];
  };
  assert.equal(service.description, 'Turns on lights.');
  assert.deepEqual(
    service.fields.map((field) => [field.id, field.name]),
    [
      ['brightness', 'Brightness'],
      ['flash', 'Flash'],
      ['transition', undefined]
    ]
  );
});

test('get service <domain> points to --domain', async () => {
  const { get } = await setup();
  assert.equal(
    (await get('service', 'light')).stderr,
    'not_found: service "light" does not exist\nhint: List this domain with `hactl get service --domain light`.\n'
  );
});

test('get floor and labels list summaries and show one in full', async () => {
  const { get } = await setup();
  assert.deepEqual((await get('floor')).json(), [
    { id: 'attic', name: 'Attic' },
    { id: 'ground', name: 'Ground', level: 0 }
  ]);
  assert.deepEqual((await get('floor', 'attic')).json(), {
    id: 'attic',
    name: 'Attic',
    aliases: ['loft'],
    icon: 'mdi:home-roof'
  });
  assert.deepEqual((await get('label')).json(), [
    { id: 'energy', name: 'Energy' },
    { id: 'night', name: 'Night', description: 'Used at night' }
  ]);
  assert.deepEqual((await get('label', 'night')).json(), {
    id: 'night',
    name: 'Night',
    description: 'Used at night',
    color: 'blue'
  });
  assert.equal((await get('floor', 'nope')).stderr, 'not_found: floor "nope" does not exist\n');
  assert.equal((await get('label', 'nope')).stderr, 'not_found: label "nope" does not exist\n');
});

const configEntries = [
  {
    entry_id: 'e-hue',
    domain: 'hue',
    title: 'Hue bridge',
    state: 'loaded',
    disabled_by: 'user'
  },
  {
    entry_id: 'e-mqtt',
    domain: 'mqtt',
    title: 'Broker',
    state: 'loaded',
    source: 'user',
    supports_unload: true,
    supports_reconfigure: false
  },
  {
    entry_id: 'e-zha',
    domain: 'zha',
    title: 'Zigbee',
    state: 'setup_error',
    reason: 'cannot open the port',
    source: 'usb',
    supports_unload: true
  }
];

const repairIssues = {
  issues: [
    { domain: 'homeassistant', issue_id: 'old_yaml', severity: 'critical' },
    {
      domain: 'mqtt',
      issue_id: 'broker_deprecated',
      severity: 'warning',
      is_fixable: false,
      created: '2026-01-02T00:00:00Z',
      translation_key: 'dep',
      translation_placeholders: { config: 'mqtt' }
    },
    {
      domain: 'zha',
      issue_id: 'radio_changed',
      severity: 'error',
      is_fixable: true,
      ignored: true,
      created: '2026-01-01T00:00:00Z'
    }
  ]
};

test('get integration lists entries sorted by id as summaries', async () => {
  const { get, ha } = await setup();
  ha.results['config_entries/get'] = configEntries;
  const result = await get('integration');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    { id: 'e-hue', domain: 'hue', title: 'Hue bridge', state: 'loaded', disabled: true },
    { id: 'e-mqtt', domain: 'mqtt', title: 'Broker', state: 'loaded' },
    {
      id: 'e-zha',
      domain: 'zha',
      title: 'Zigbee',
      state: 'setup_error',
      reason: 'cannot open the port'
    }
  ]);
});

test('get integration <id> shows one entry in full, or not_found', async () => {
  const { get, ha } = await setup();
  ha.results['config_entries/get'] = configEntries;
  assert.deepEqual((await get('integration', 'e-mqtt')).json(), {
    id: 'e-mqtt',
    domain: 'mqtt',
    title: 'Broker',
    state: 'loaded',
    source: 'user',
    supportsUnload: true,
    supportsReconfigure: false
  });
  const unknown = await get('integration', 'e-nope');
  assert.equal(unknown.stdout, '');
  assert.equal(unknown.stderr, 'not_found: integration "e-nope" does not exist\n');
});

test('get repair filters by domain and severity, and shows one by id', async () => {
  const { get, ha } = await setup();
  ha.results['repairs/list_issues'] = repairIssues;
  assert.deepEqual(ids(await get('repair', '--domain', 'mqtt')), ['mqtt/broker_deprecated']);
  assert.deepEqual(ids(await get('repair', '--severity', 'error')), ['zha/radio_changed']);
  assert.deepEqual(ids(await get('repair', '--severity', 'warning')), ['mqtt/broker_deprecated']);
  assert.deepEqual(ids(await get('repair', '--domain', 'nope')), []);
  const one = await get('repair', 'zha/radio_changed');
  assert.equal(one.exitCode, 0, one.stderr);
  assert.equal((one.json() as { ignored: boolean }).ignored, true);
  const unknown = await get('repair', 'mqtt/nope');
  assert.equal(unknown.stdout, '');
  assert.equal(unknown.stderr, 'not_found: repairs issue "mqtt/nope" does not exist\n');
  const [urls, sent] = [ha.urls.length, ha.sent.length];
  const bad = await get('repair', '--severity', 'fatal');
  assert.match(bad.stderr, /^usage_error/);
  assert.equal(bad.stdout, '');
  assert.equal(ha.urls.length, urls);
  assert.equal(ha.sent.length, sent);
});

test('get entity filters by floor through the area, and by own labels only', async () => {
  const { get, ha } = await setup();
  ha.results['config/entity_registry/list'] = [
    { entity_id: 'light.kitchen', device_id: 'dev-kitchen' },
    { entity_id: 'sensor.hall_temp', area_id: 'hall', labels: ['night'] }
  ];
  ha.results['config/device_registry/list'] = [
    { id: 'dev-kitchen', area_id: 'kitchen', labels: ['night'] }
  ];
  assert.deepEqual(ids(await get('entity', '--floor', 'ground')), ['sensor.hall_temp']);
  assert.deepEqual(ids(await get('entity', '--label', 'night')), ['sensor.hall_temp']);
  assert.deepEqual(ids(await get('entity', '--floor', 'attic')), []);
  ha.results['config/area_registry/list'] = [
    { area_id: 'kitchen', name: 'Kitchen', floor_id: 'ground' },
    { area_id: 'hall', name: 'Hall' }
  ];
  assert.deepEqual(ids(await get('entity', '--floor', 'ground')), ['light.kitchen']);
  const floor = await get('entity', '--floor', 'nope');
  assert.equal(floor.stdout, '');
  assert.equal(floor.stderr, 'not_found: floor "nope" does not exist\n');
  const label = await get('entity', '--label', 'nope');
  assert.equal(label.stderr, 'not_found: label "nope" does not exist\n');
});

test('entity and device reads do not depend on unrelated registries', async () => {
  const { get, ha } = await setup();
  for (const kind of ['floor', 'area', 'label'])
    ha.failures[`config/${kind}_registry/list`] = 'unavailable';
  assert.deepEqual((await get('entity', '--domain', 'sensor', '--count')).json(), { count: 2 });
  assert.deepEqual((await get('device', '--count')).json(), { count: 2 });
  assert.equal((await get('entity', '--floor', 'ground')).exitCode, 1);
  assert.equal((await get('device', '--area', 'hall')).exitCode, 1);
});

test('--limit truncates and --count counts the filtered list', async () => {
  const { get } = await setup();
  assert.deepEqual(ids(await get('entity', '--limit', '2')), [
    'automation.hall_light',
    'automation.legacy'
  ]);
  assert.deepEqual(ids(await get('area', '--limit', '1')), ['hall']);
  assert.deepEqual((await get('entity', '--domain', 'sensor', '--count')).json(), { count: 2 });
  assert.deepEqual((await get('area', '--count')).json(), { count: 3 });
  assert.deepEqual((await get('device', '--count')).json(), { count: 2 });
  assert.deepEqual((await get('floor', '--count')).json(), { count: 2 });
  assert.deepEqual((await get('label', '--count')).json(), { count: 2 });
  assert.deepEqual((await get('service', '--domain', 'light', '--count')).json(), { count: 2 });
});

test('--limit and --count misuse is a usage_error without connecting', async () => {
  const { get, ha } = await setup();
  await Promise.all(
    [
      ['entity', '--limit', '2', '--count'],
      ['entity', 'light.kitchen', '--limit', '2'],
      ['entity', 'light.kitchen', '--count'],
      ['area', '--limit', '0'],
      ['device', '--limit', 'two'],
      ['service', 'light.turn_on', '--limit', '3']
    ].map(async (args) => {
      const result = await get(...args);
      assert.equal(result.stdout, '', args.join(' '));
      assert.match(result.stderr, /^usage_error/, args.join(' '));
      assert.notEqual(result.exitCode, 0, args.join(' '));
    })
  );
  assert.deepEqual(ha.urls, []);
});
