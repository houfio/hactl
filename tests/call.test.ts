import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildServiceData } from '../src/commands/service.ts';
import { FakeHa, FakeKeychain, FakeSsh, hactl, tempDir } from './helpers.ts';

const change = (entity: string, state: string | null, context = 'other') => ({
  event_type: 'state_changed',
  data: { entity_id: entity, new_state: state === null ? null : { state } },
  context: { id: context }
});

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
  ha.results = {
    call_service: { context: { id: 'call' }, response: null },
    get_services: {
      light: { turn_on: {}, turn_off: {} },
      script: { report: { response: { optional: true } } },
      weather: { get_forecasts: { response: { optional: false } } }
    },
    extract_from_target: { referenced_entities: [] },
    get_states: [],
    'config/entity_registry/list': ['cover.named', 'light.a'].map((id) => ({ entity_id: id })),
    'config/area_registry/list': ['a', 'b', 'hall'].map((id) => ({ area_id: id, name: id })),
    'config/device_registry/list': [{ id: 'dev' }]
  };
  const ssh = new FakeSsh();
  const call = (...args: string[]) => hactl(['call', ...args], { home, keychain, ha, ssh });
  const sent = (type: string) => ha.sent.find((message) => message['type'] === type);
  const types = () => ha.sent.slice(1).map((message) => message['type']);
  /** Emits `events` once HA has answered the call, `ms` later. */
  const after = (ms: number, ...events: unknown[]) => {
    const previous = ha.onCommand;
    ha.onCommand = (command) => {
      previous(command);
      if (command === 'call_service') {
        setTimeout(() => events.forEach((event) => ha.emit(event)), ms);
      }
    };
  };
  return { call, keychain, ha, ssh, sent, types, after };
}

test("prints the call's changes, the latest per entity, sorted, and leaves out others", async () => {
  const { call, after, ssh } = await setup();
  after(
    5,
    change('light.b', 'on', 'call'),
    change('light.a', 'off', 'call'),
    change('light.a', 'on', 'call'),
    change('light.removed', null, 'call'),
    change('sensor.unrelated', '1')
  );
  const result = await call('light.turn_on', '--wait', '0.05');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    { id: 'light.a', state: 'on' },
    { id: 'light.b', state: 'on' }
  ]);
  assert.equal(ssh.calls.length, 0);
});

test('without targets nothing is looked up, and no change prints []', async () => {
  const { call, types, sent } = await setup();
  const result = await call('light.turn_on', '--data', '{"brightness":1}', '--wait', '0.01');
  assert.deepEqual(result.json(), []);
  assert.deepEqual(types(), ['get_services', 'subscribe_events', 'call_service']);
  assert.deepEqual(sent('call_service')?.['service_data'], { brightness: 1 });
});

test('targeted entities count without the context, filtered by domain, with members', async () => {
  const { call, ha, after, sent } = await setup();
  ha.results['extract_from_target'] = {
    referenced_entities: ['light.group', 'media_player.speaker']
  };
  ha.results['get_states'] = [
    {
      entity_id: 'light.group',
      state: 'off',
      attributes: { entity_id: ['light.member', 'light.nested'] },
      last_changed: 'x'
    },
    {
      entity_id: 'light.nested',
      state: 'off',
      attributes: { entity_id: ['switch.deep', 'light.group'] },
      last_changed: 'x'
    }
  ];
  after(
    5,
    change('light.group', 'on'),
    change('light.member', 'on'),
    change('switch.deep', 'on'),
    change('media_player.speaker', 'playing')
  );
  const result = await call('light.turn_on', '--area', 'hall', '--wait', '0.05');
  assert.deepEqual(
    (result.json() as { id: string }[]).map((item) => item.id),
    ['light.group', 'light.member', 'switch.deep']
  );
  assert.deepEqual(sent('extract_from_target')?.['target'], { area_id: ['hall'] });
});

test('homeassistant services target every domain, and a named entity always counts', async () => {
  const { call, ha, after } = await setup();
  ha.results['extract_from_target'] = { referenced_entities: ['media_player.speaker'] };
  after(5, change('media_player.speaker', 'off'), change('cover.named', 'open'));
  const result = await call(
    'homeassistant.turn_off',
    '--area',
    'hall',
    '--entity',
    'cover.named',
    '--wait',
    '0.05'
  );
  assert.equal((result.json() as unknown[]).length, 2);
});

test('a change does not end the wait early', async () => {
  const { call, after } = await setup();
  after(5, change('light.quick', 'on', 'call'));
  after(100, change('light.late', 'on', 'call'));
  const result = await call('light.turn_on', '--wait', '0.2');
  assert.equal((result.json() as unknown[]).length, 2);
});

test('the checks share one get_states, and a state change before the call is dropped', async () => {
  const { call, ha, types } = await setup();
  ha.results['get_states'] = [
    { entity_id: 'light.a', state: 'on', attributes: {}, last_changed: 'x' }
  ];
  ha.onCommand = (command) => {
    if (command === 'subscribe_events') {
      void Promise.resolve().then(() => ha.emit(change('light.a', 'on', 'call')));
    }
  };
  const result = await call('light.turn_on', '--entity', 'light.a', '--wait', '0.05');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), []);
  assert.deepEqual(types(), [
    'get_services',
    'get_states',
    'extract_from_target',
    'subscribe_events',
    'call_service'
  ]);
});

test('--wait 0 looks nothing up and does not wait', async () => {
  const { call, types, after } = await setup();
  after(20, change('light.a', 'on', 'call'));
  const result = await call('light.turn_on', '--entity', 'light.a', '--wait', '0');
  assert.deepEqual(result.json(), []);
  assert.deepEqual(types(), [
    'get_services',
    'get_states',
    'config/entity_registry/list',
    'subscribe_events',
    'call_service'
  ]);
});

test('a connection lost while waiting fails with unreachable', async () => {
  const { call, ha } = await setup();
  ha.onCommand = (command) => {
    if (command === 'call_service') {
      setTimeout(() => ha.drop(), 5);
    }
  };
  const result = await call('light.turn_on', '--wait', '60');
  assert.match(result.stderr, /^unreachable: /);
  assert.equal(result.stdout, '');
});

test('targets and data are combined, and a target flag wins over data', async () => {
  const { call, sent } = await setup();
  await call('light.turn_on', '--area', 'a', '--area', 'b', '--data', '{"x":1}', '--wait', '0');
  assert.deepEqual(sent('call_service')?.['service_data'], { x: 1, area_id: ['a', 'b'] });
  assert.deepEqual(buildServiceData({ entity: ['light.a'], data: { entity_id: 'light.b' } }), {
    entity_id: ['light.a']
  });
});

test('--entity all on its own is sent as a string and targets the whole domain', async () => {
  const { call, ha, sent, after } = await setup();
  ha.results['get_states'] = [
    { entity_id: 'light.a', state: 'off', attributes: {}, last_changed: 'x' },
    { entity_id: 'switch.b', state: 'off', attributes: {}, last_changed: 'x' }
  ];
  after(5, change('light.a', 'on'), change('switch.b', 'on'));
  const result = await call('light.turn_on', '--entity', 'all', '--wait', '0.05');
  assert.deepEqual(result.json(), [{ id: 'light.a', state: 'on' }]);
  assert.deepEqual(sent('call_service')?.['service_data'], { entity_id: 'all' });
  assert.equal(sent('extract_from_target'), undefined);
  assert.deepEqual(buildServiceData({ entity: ['all', 'light.a'] }), {
    entity_id: ['all', 'light.a']
  });
});

test('bad arguments fail with usage_error before connecting', async () => {
  const { call, ha } = await setup();
  const cases = [
    ['turn_on'],
    ['light.turn.on'],
    ['light.turn_on', '--data', '[1]'],
    ['light.turn_on', '--data', '{'],
    ['light.turn_on', '--wait', 'soon'],
    ['light.turn_on', '--wait=-1'],
    ['light.turn_on', '--response', '--wait', '1'],
    ['light.turn_on', '--dry-run', '--wait', '1'],
    ['light.turn_on', '--dry-run', '--response']
  ];
  await Promise.all(
    cases.map(async (args) => {
      const result = await call(...args);
      assert.match(result.stderr, /^usage_error: /, args.join(' '));
      assert.equal(result.exitCode & 0xff, 252);
    })
  );
  assert.deepEqual(ha.urls, []);
});

test('--response prints the response data from the one request', async () => {
  const { call, ha, types, sent } = await setup();
  const response = { 'weather.home': { forecast: [] } };
  ha.results['call_service'] = { context: { id: 'call' }, response };
  const result = await call('script.report', '--response');
  assert.deepEqual(result.json(), response);
  assert.deepEqual(types(), ['get_services', 'call_service']);
  assert.equal(sent('call_service')?.['return_response'], true);
});

test("HA's errors map to codes and hints without further requests", async () => {
  const cases = [
    [
      { code: 'not_found', message: 'gone', translation_key: 'service_not_found' },
      'not_found: service "light.turn_on" does not exist\n'
    ],
    [
      { code: 'invalid_format', message: "not a valid option at 'bogus'" },
      "ha_error: call_service failed: not a valid option at 'bogus'\nhint: See `hactl get services light.turn_on` for its fields.\n"
    ],
    [{ code: 'home_assistant_error', message: 'boom' }, 'ha_error: call_service failed: boom\n']
  ] as const;
  await Promise.all(
    cases.map(async ([failure, expected]) => {
      const { call, ha, types } = await setup();
      ha.failures['call_service'] = failure;
      const result = await call('light.turn_on');
      assert.equal(result.stderr, expected);
      assert.equal(result.stdout, '');
      assert.deepEqual(types(), ['get_services', 'subscribe_events', 'call_service']);
    })
  );
});

test('a target flag naming nothing fails with not_found without calling', async () => {
  const cases = [
    ['--entity', 'light.nope', 'entity "light.nope"'],
    ['--area', 'nope', 'area "nope"'],
    ['--device', 'nope', 'device "nope"']
  ] as const;
  await Promise.all(
    cases.map(async ([flag, id, named]) => {
      const { call, sent } = await setup();
      const result = await call('light.turn_on', flag, id);
      assert.equal(result.stderr, `not_found: ${named} does not exist\n`);
      assert.equal(sent('call_service'), undefined);
    })
  );
});

test('changes carry only the attributes that differ', async () => {
  const { call, after } = await setup();
  const changed = (before: object, now: object) => ({
    data: {
      entity_id: 'light.a',
      old_state: { state: 'on', attributes: before },
      new_state: { state: 'on', attributes: now }
    },
    context: { id: 'call' }
  });
  after(
    5,
    changed({ brightness: 80, mode: 'x', gone: 1 }, { brightness: 50, mode: 'x' }),
    changed(
      { brightness: 50, mode: 'x' },
      { brightness: 20, mode: 'x', entity_picture: '/p?token=abc&v=1' }
    )
  );
  const result = await call('light.turn_on', '--wait', '0.05');
  assert.deepEqual(result.json(), [
    {
      id: 'light.a',
      state: 'on',
      attributes: { brightness: 20, gone: null, entity_picture: '/p?token=abc&v=1' }
    }
  ]);
});

test('--floor and --label are sent as targets, and unknown ones call nothing', async () => {
  const { call, ha, sent, types } = await setup();
  ha.results['config/floor_registry/list'] = [{ floor_id: 'ground', name: 'Ground' }];
  ha.results['config/label_registry/list'] = [{ label_id: 'night', name: 'Night' }];
  const missing = await call('light.turn_off', '--floor', 'nope');
  assert.equal(missing.stderr, 'not_found: floor "nope" does not exist\n');
  const label = await call('light.turn_off', '--label', 'nope');
  assert.equal(label.stderr, 'not_found: label "nope" does not exist\n');
  assert.equal(types().includes('call_service'), false);
  const result = await call(
    'light.turn_off',
    '--floor',
    'ground',
    '--label',
    'night',
    '--wait',
    '0'
  );
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(sent('call_service')?.['service_data'], {
    floor_id: ['ground'],
    label_id: ['night']
  });
});

test('a dry run prints the service, data and sorted targets without calling', async () => {
  const { call, ha, sent } = await setup();
  const state = (entity_id: string, entity?: string[]) => ({
    entity_id,
    state: 'on',
    attributes: entity === undefined ? {} : { entity_id: entity },
    last_changed: 'x'
  });
  ha.results['get_states'] = [
    state('light.group', ['light.member', 'light.nested']),
    state('light.nested', ['light.deep']),
    state('light.member'),
    state('light.deep')
  ];
  const result = await call(
    'light.turn_on',
    '--entity',
    'light.group',
    '--data',
    '{"brightness":50}',
    '--dry-run'
  );
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    service: 'light.turn_on',
    data: { brightness: 50, entity_id: ['light.group'] },
    entities: ['light.deep', 'light.group', 'light.member', 'light.nested']
  });
  assert.equal(sent('call_service'), undefined);
  assert.equal(sent('subscribe_events'), undefined);
});

test("--entity all --dry-run lists every entity of the service's domain", async () => {
  const { call, ha, sent } = await setup();
  ha.results['get_states'] = ['light.a', 'light.b', 'switch.b'].map((entity_id) => ({
    entity_id,
    state: 'on',
    attributes: {},
    last_changed: 'x'
  }));
  const result = await call('light.turn_off', '--entity', 'all', '--dry-run');
  assert.deepEqual(result.json(), {
    service: 'light.turn_off',
    data: { entity_id: 'all' },
    entities: ['light.a', 'light.b']
  });
  assert.equal(sent('call_service'), undefined);
});

test('a dry run without targets or data leaves out data and prints no entities', async () => {
  const { call } = await setup();
  const result = await call('light.turn_off', '--dry-run');
  assert.deepEqual(result.json(), { service: 'light.turn_off', entities: [] });
});

test('a dry run fails like a call on unknown targets and services', async () => {
  const { call, sent } = await setup();
  const entity = await call('light.turn_on', '--entity', 'light.nope', '--dry-run');
  assert.equal(entity.stderr, 'not_found: entity "light.nope" does not exist\n');
  const service = await call('bogus.poke', '--dry-run');
  assert.equal(service.stderr, 'not_found: service "bogus.poke" does not exist\n');
  assert.equal(sent('call_service'), undefined);
  assert.equal(sent('subscribe_events'), undefined);
});

test('a service that requires a response prints it without --response', async () => {
  const { call, ha, sent, ssh } = await setup();
  ha.results['call_service'] = {
    context: { id: 'call' },
    response: { 'weather.home': { forecast: [] } }
  };
  const result = await call(
    'weather.get_forecasts',
    '--area',
    'hall',
    '--data',
    '{"type":"daily"}'
  );
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { 'weather.home': { forecast: [] } });
  assert.equal(sent('call_service')?.['return_response'], true);
  assert.deepEqual(sent('call_service')?.['service_data'], { type: 'daily', area_id: ['hall'] });
  assert.equal(ssh.calls.length, 0);
});

test('a service that requires a response cannot be watched with --wait', async () => {
  const { call, sent } = await setup();
  const result = await call('weather.get_forecasts', '--wait', '5');
  assert.match(result.stderr, /^usage_error: /);
  assert.equal(sent('call_service'), undefined);
  assert.equal(sent('subscribe_events'), undefined);
});

test("a required response prints and HA's errors are explained", async () => {
  const { call, ha } = await setup();
  ha.results['call_service'] = { context: { id: 'call' }, response: { forecast: 'x' } };
  assert.deepEqual((await call('weather.get_forecasts')).json(), { forecast: 'x' });
  ha.failures['call_service'] = { code: 'invalid_format', message: 'bad format' };
  assert.equal(
    (await call('weather.get_forecasts')).stderr,
    'ha_error: call_service failed: bad format\nhint: See `hactl get services weather.get_forecasts` for its fields.\n'
  );
});

test('a required-response call fails not_found on unknown services and targets', async () => {
  const { call, ha, sent } = await setup();
  ha.failures['call_service'] = {
    code: 'service_not_found',
    message: 'Service not found.',
    translation_key: 'service_not_found'
  };
  await Promise.all(
    (
      [
        [['light.nope'], 'service "light.nope"'],
        [['nope.nope'], 'service "nope.nope"'],
        [['light.constructor'], 'service "light.constructor"']
      ] as const
    ).map(async ([args, named]) => {
      const result = await call(...args);
      assert.equal(result.stderr, `not_found: ${named} does not exist\n`);
    })
  );
  delete ha.failures['call_service'];
  ha.sent.length = 0;
  const targeted = await call('weather.get_forecasts', '--entity', 'weather.nope');
  assert.equal(targeted.stderr, 'not_found: entity "weather.nope" does not exist\n');
  assert.equal(sent('call_service'), undefined);
});
