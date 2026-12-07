import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { FakeHa, FakeKeychain, FakeSsh, haFixtures, hactl, tempDir } from './helpers.ts';

const fixtures = await haFixtures();

/** A home whose active context `home` has no SSH and a token the fake HA accepts. */
async function setup() {
  const home = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, 'contexts.json'),
    JSON.stringify({
      contexts: [{ name: 'home', url: 'https://ha.example', install: { type: 'haos' } }]
    })
  );
  await writeFile(join(folder, 'config.json'), JSON.stringify({ context: 'home' }));
  const keychain = new FakeKeychain();
  const ha = new FakeHa();
  keychain.tokens.set('home', ha.token);
  ha.results = { ...fixtures };
  const ssh = new FakeSsh();
  const get = (...args: string[]) => hactl(['get', ...args], { home, keychain, ha, ssh });
  return { get, keychain, ha, ssh };
}

const ids = (result: { json: () => unknown }) =>
  (result.json() as { id: string }[]).map((item) => item.id);

test('get alone prints help listing the resources', async () => {
  const result = await hactl(['get'], { home: await tempDir() });
  assert.equal(result.exitCode, 0, result.stderr);
  const commands = result.stdout.slice(result.stdout.indexOf('COMMANDS'));
  const listed = [...commands.matchAll(/^ {2}(\S+)/gm)].map((match) => match[1]);
  assert.deepEqual(listed, [
    'entities',
    'devices',
    'areas',
    'floors',
    'labels',
    'services',
    'integrations',
    'repairs',
    'automations',
    'scripts',
    'scenes',
    'dashboards'
  ]);
});

test('get areas lists areas sorted by id, without any SSH call', async () => {
  const { get, ssh } = await setup();
  const result = await get('areas');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(ids(result), ['hall', 'kitchen', 'living']);
  assert.equal(ssh.calls.length, 0);
});

test('get services lists summaries and filters by domain, without any SSH call', async () => {
  const { get, ssh } = await setup();
  assert.deepEqual(
    ids(await get('services')),
    ['light.turn_on', 'light.turn_off', 'weather.get_forecasts'].sort()
  );
  assert.deepEqual((await get('services', '--domain', 'weather')).json(), [
    { id: 'weather.get_forecasts', name: 'Get forecasts', description: 'Get the forecast.' }
  ]);
  assert.deepEqual((await get('services', '--domain', 'foo')).json(), []);
  assert.equal(ssh.calls.length, 0);
});

test('get services <id> shows one service with its fields', async () => {
  const { get } = await setup();
  const result = (await get('services', 'weather.get_forecasts')).json() as { response: string };
  assert.equal(result.response, 'required');
  assert.equal(
    (await get('services', 'light.nope')).stderr,
    'not_found: service "light.nope" does not exist\n'
  );
});

test('get areas <id> prints one area', async () => {
  const { get } = await setup();
  assert.deepEqual((await get('areas', 'kitchen')).json(), {
    id: 'kitchen',
    name: 'Kitchen',
    labels: []
  });
});

test('an unknown id fails with not_found and prints nothing', async () => {
  const { get } = await setup();
  const result = await get('entities', 'light.nope');
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'not_found: entity "light.nope" does not exist\n');
});

test('get devices lists summaries, filters by area, and shows one in full', async () => {
  const { get } = await setup();
  assert.deepEqual((await get('devices')).json(), [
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
  assert.deepEqual(ids(await get('devices', '--area', 'kitchen')), ['dev-kitchen']);
  assert.deepEqual((await get('devices', 'dev-plug')).json(), {
    id: 'dev-plug',
    name: 'Desk plug',
    integrations: ['matter'],
    labels: []
  });
});

test('get entities lists entities with a state as summaries', async () => {
  const { get } = await setup();
  const result = await get('entities');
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

test('get entities filters by domain, area and device, combined', async () => {
  const { get } = await setup();
  assert.deepEqual(ids(await get('entities', '--domain', 'sensor')), [
    'sensor.hall_temp',
    'sensor.yaml_only'
  ]);
  assert.deepEqual(ids(await get('entities', '--area', 'kitchen')), ['light.kitchen']);
  assert.deepEqual(ids(await get('entities', '--device', 'dev-kitchen')), [
    'light.kitchen',
    'sensor.hall_temp'
  ]);
  assert.deepEqual(ids(await get('entities', '--domain', 'light', '--area', 'hall')), []);
});

test('a filter value that does not exist fails with not_found', async () => {
  const { get } = await setup();
  const cases = [
    [['entities', '--area', 'foo'], 'area "foo" does not exist'],
    [['entities', '--device', 'foo'], 'device "foo" does not exist'],
    [['devices', '--area', 'foo'], 'area "foo" does not exist']
  ] as const;
  await Promise.all(
    cases.map(async ([args, message]) => {
      const result = await get(...args);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, `not_found: ${message}\n`);
    })
  );
  assert.deepEqual((await get('devices', '--area', 'hall')).json(), []);
  assert.deepEqual((await get('entities', '--domain', 'foo')).json(), []);
});

test('get entities --all adds disabled entities without a state', async () => {
  const { get } = await setup();
  const unused = ((await get('entities', '--all')).json() as { id: string; state?: string }[]).find(
    (entity) => entity.id === 'sensor.unused'
  );
  assert.deepEqual(unused, {
    id: 'sensor.unused',
    name: 'Signal strength',
    device: 'dev-plug',
    integration: 'matter',
    disabled: true
  });
});

test('get entities <id> shows a disabled entity in full', async () => {
  const { get } = await setup();
  assert.deepEqual((await get('entities', 'sensor.unused')).json(), {
    id: 'sensor.unused',
    name: 'Signal strength',
    device: 'dev-plug',
    integration: 'matter',
    labels: [],
    disabled: true
  });
});

test('a missing token fails with token_missing before connecting', async () => {
  const { get, keychain, ha } = await setup();
  keychain.tokens.delete('home');
  const result = await get('entities');
  assert.match(result.stderr, /^token_missing: /);
  assert.deepEqual(ha.urls, []);
});

test('an unexpected registry shape fails with ha_error', async () => {
  const { get, ha } = await setup();
  ha.results['config/area_registry/list'] = [{ name: 'no id' }];
  const result = await get('areas');
  assert.match(
    result.stderr,
    /^ha_error: config\/area_registry\/list returned an unexpected result/
  );
});

test('a schema error redacts the active token quoted in the invalid field path', async () => {
  const { get, ha } = await setup();
  ha.results['get_services'] = { test: { [ha.token]: { description: 1 } } };
  const result = await get('services');
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^ha_error: .*test\["REDACTED"\]\.description/);
});

test('the active token is redacted even when HA embeds it in an identifier', async () => {
  const { get, ha } = await setup();
  const id = `kitchen_${ha.token}`;
  ha.results['config/area_registry/list'] = [{ area_id: id, name: 'Kitchen' }];
  const result = await get('areas', id);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { id: 'kitchen_REDACTED', name: 'Kitchen' });
});

test('get entities redacts credentials in attributes', async () => {
  const { get, ha } = await setup();
  ha.results['get_states'] = [
    {
      entity_id: 'camera.door',
      state: 'idle',
      attributes: { access_token: 'abc', entity_picture: '/p?token=abc', has_password: true },
      last_changed: '2026-01-01T00:00:00Z'
    }
  ];
  const entity = (await get('entities', 'camera.door')).json() as { attributes: object };
  assert.deepEqual(entity.attributes, {
    access_token: 'REDACTED',
    entity_picture: '/p?token=REDACTED',
    has_password: true
  });
});

test('get services takes missing names and descriptions from the translations', async () => {
  const { get, ha } = await setup();
  const key = 'component.light.services.turn_on';
  ha.results['frontend/get_translations'] = {
    resources: {
      [`${key}.description`]: 'Turns on lights.',
      [`${key}.fields.flash.name`]: 'Flash',
      [`${key}.fields.brightness.name`]: 'Other'
    }
  };
  const service = (await get('services', 'light.turn_on')).json() as {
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

test('get services still lists services when the translations command fails', async () => {
  const { get, ha } = await setup();
  ha.failures['frontend/get_translations'] = 'unknown command';
  const result = await get('services');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(
    ids(result),
    ['light.turn_on', 'light.turn_off', 'weather.get_forecasts'].sort()
  );
});

test('get services <domain> points to --domain', async () => {
  const { get } = await setup();
  assert.equal(
    (await get('services', 'light')).stderr,
    'not_found: service "light" does not exist\nhint: List this domain with `hactl get services --domain light`.\n'
  );
});

test('names, labels, states and descriptions are redacted, ids are not', async () => {
  const { get, ha } = await setup();
  ha.results['get_states'] = [
    {
      entity_id: 'lock.secret_door',
      state: 'https://x/p?token=abc',
      attributes: { friendly_name: 'rtsp://u:p@cam' },
      last_changed: '2026-01-01T00:00:00Z'
    },
    {
      entity_id: 'input_text.alarm',
      state: '1234',
      attributes: { mode: 'password' },
      last_changed: '2026-01-01T00:00:00Z'
    }
  ];
  ha.results['config/entity_registry/list'] = [
    { entity_id: 'lock.secret_door', labels: [`label ${ha.token}`] }
  ];
  const door = (await get('entities', 'lock.secret_door')).json() as Record<string, unknown>;
  assert.equal(door['id'], 'lock.secret_door');
  assert.equal(door['name'], 'rtsp://REDACTED@cam');
  assert.equal(door['state'], 'https://x/p?token=REDACTED');
  assert.deepEqual(door['labels'], ['label REDACTED']);
  const alarm = (await get('entities', 'input_text.alarm')).json() as { state: string };
  assert.equal(alarm.state, 'REDACTED');

  ha.results['config/area_registry/list'] = [{ area_id: 'a', name: 'Bearer abc.def' }];
  assert.equal(((await get('areas', 'a')).json() as { name: string }).name, 'Bearer REDACTED');
});

test('get floors and labels list summaries and show one in full', async () => {
  const { get } = await setup();
  assert.deepEqual((await get('floors')).json(), [
    { id: 'attic', name: 'Attic' },
    { id: 'ground', name: 'Ground', level: 0 }
  ]);
  assert.deepEqual((await get('floors', 'attic')).json(), {
    id: 'attic',
    name: 'Attic',
    aliases: ['loft'],
    icon: 'mdi:home-roof'
  });
  assert.deepEqual((await get('labels')).json(), [
    { id: 'energy', name: 'Energy' },
    { id: 'night', name: 'Night', description: 'Used at night' }
  ]);
  assert.deepEqual((await get('labels', 'night')).json(), {
    id: 'night',
    name: 'Night',
    description: 'Used at night',
    color: 'blue'
  });
  assert.equal((await get('floors', 'nope')).stderr, 'not_found: floor "nope" does not exist\n');
  assert.equal((await get('labels', 'nope')).stderr, 'not_found: label "nope" does not exist\n');
});

test('get entities filters by floor through the area, and by own labels only', async () => {
  const { get, ha } = await setup();
  ha.results['config/entity_registry/list'] = [
    { entity_id: 'light.kitchen', device_id: 'dev-kitchen' },
    { entity_id: 'sensor.hall_temp', area_id: 'hall', labels: ['night'] }
  ];
  ha.results['config/device_registry/list'] = [
    { id: 'dev-kitchen', area_id: 'kitchen', labels: ['night'] }
  ];
  assert.deepEqual(ids(await get('entities', '--floor', 'ground')), ['sensor.hall_temp']);
  assert.deepEqual(ids(await get('entities', '--label', 'night')), ['sensor.hall_temp']);
  assert.deepEqual(ids(await get('entities', '--floor', 'attic')), []);
  ha.results['config/area_registry/list'] = [
    { area_id: 'kitchen', name: 'Kitchen', floor_id: 'ground' },
    { area_id: 'hall', name: 'Hall' }
  ];
  assert.deepEqual(ids(await get('entities', '--floor', 'ground')), ['light.kitchen']);
  const floor = await get('entities', '--floor', 'nope');
  assert.equal(floor.stdout, '');
  assert.equal(floor.stderr, 'not_found: floor "nope" does not exist\n');
  const label = await get('entities', '--label', 'nope');
  assert.equal(label.stderr, 'not_found: label "nope" does not exist\n');
});

test('get entities filters by --state and --search, combined with other filters', async () => {
  const { get } = await setup();
  assert.deepEqual(ids(await get('entities', '--state', 'off')), [
    'script.notify_all',
    'switch.hidden_plug'
  ]);
  assert.deepEqual(ids(await get('entities', '--state', 'nope')), []);
  assert.deepEqual(ids(await get('entities', '--search', 'hall')), [
    'automation.hall_light',
    'sensor.hall_temp'
  ]);
  assert.deepEqual(ids(await get('entities', '--search', 'HUE')), [
    'light.kitchen',
    'sensor.hall_temp'
  ]);
  assert.deepEqual(
    ids(await get('entities', '--domain', 'sensor', '--search', 'temp', '--state', '19.5')),
    ['sensor.hall_temp']
  );
});

test('--state matches the printed state without matching raw credential values', async () => {
  const { get, ha } = await setup();
  const state = 'https://example.test/feed?token=fixture';
  ha.results['get_states'] = [
    {
      entity_id: 'camera.feed',
      state,
      attributes: {},
      last_changed: '2026-01-01T00:00:00Z'
    },
    {
      entity_id: 'input_text.demo',
      state: 'synthetic-example',
      attributes: { mode: 'password' },
      last_changed: '2026-01-01T00:00:00Z'
    }
  ];
  assert.deepEqual((await get('entities', '--state', state, '--count')).json(), { count: 0 });
  assert.deepEqual(
    ids(await get('entities', '--state', 'https://example.test/feed?token=REDACTED')),
    ['camera.feed']
  );
  assert.deepEqual((await get('entities', '--state', 'synthetic-example', '--count')).json(), {
    count: 0
  });
  assert.deepEqual(ids(await get('entities', '--state', 'REDACTED')), ['input_text.demo']);
});

test('--limit truncates and --count counts the filtered list', async () => {
  const { get } = await setup();
  assert.deepEqual(ids(await get('entities', '--limit', '2')), [
    'automation.hall_light',
    'automation.legacy'
  ]);
  assert.deepEqual(ids(await get('areas', '--limit', '1')), ['hall']);
  assert.deepEqual((await get('entities', '--domain', 'sensor', '--count')).json(), { count: 2 });
  assert.deepEqual((await get('areas', '--count')).json(), { count: 3 });
  assert.deepEqual((await get('devices', '--count')).json(), { count: 2 });
  assert.deepEqual((await get('floors', '--count')).json(), { count: 2 });
  assert.deepEqual((await get('labels', '--count')).json(), { count: 2 });
  assert.deepEqual((await get('services', '--domain', 'light', '--count')).json(), { count: 2 });
});

test('--limit and --count misuse is a usage_error without connecting', async () => {
  const { get, ha } = await setup();
  await Promise.all(
    [
      ['entities', '--limit', '2', '--count'],
      ['entities', 'light.kitchen', '--limit', '2'],
      ['entities', 'light.kitchen', '--count'],
      ['areas', '--limit', '0'],
      ['devices', '--limit', 'two'],
      ['services', 'light.turn_on', '--limit', '3']
    ].map(async (args) => {
      const result = await get(...args);
      assert.equal(result.stdout, '', args.join(' '));
      assert.match(result.stderr, /^usage_error/, args.join(' '));
      assert.notEqual(result.exitCode, 0, args.join(' '));
    })
  );
  assert.deepEqual(ha.urls, []);
});
