import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildServiceData } from '../src/commands/service.ts';
import {
  FakeFetch,
  FakeHa,
  FakeKeychain,
  FakeSsh,
  hactl,
  jsonResponse,
  tempDir
} from './helpers.ts';

const state = (entity_id: string, value: string, attributes: Record<string, unknown> = {}) => ({
  entity_id,
  state: value,
  attributes,
  last_changed: 'x',
  last_updated: 'x',
  context: { id: 'c' }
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
  const fetch = new FakeFetch();
  keychain.tokens.set('home', ha.token);
  ha.results = {
    get_services: {
      homeassistant: { turn_off: {}, restart: {} },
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
  fetch.respond = () => jsonResponse([]);
  const ssh = new FakeSsh();
  const call = (...args: string[]) => hactl(['call', ...args], { home, keychain, ha, ssh, fetch });
  const post = () => fetch.requests.find((request) => request.init?.method === 'POST');
  const sent = (type: string) => ha.sent.find((message) => message['type'] === type);
  return { call, ha, fetch, ssh, post, sent };
}

test('prints the changed states Home Assistant reports, sorted by id, attributes exact', async () => {
  const { call, fetch, post, ssh } = await setup();
  fetch.respond = () =>
    jsonResponse([
      state('light.b', 'on', { brightness: 200, friendly_name: 'B' }),
      state('light.a', 'off')
    ]);
  const result = await call('light.turn_on');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    { id: 'light.a', state: 'off', attributes: {} },
    { id: 'light.b', state: 'on', attributes: { brightness: 200, friendly_name: 'B' } }
  ]);
  assert.equal(post()?.['url'], 'https://ha.example/api/services/light/turn_on');
  assert.equal(ssh.calls.length, 0);
});

test('an empty changed list prints []', async () => {
  const { call } = await setup();
  const result = await call('light.turn_on', '--data', '{"brightness":1}');
  assert.deepEqual(result.json(), []);
  assert.equal((result.json() as unknown[]).length, 0);
});

test('--wait fails with usage_error before connecting', async () => {
  const { call, ha, fetch } = await setup();
  const result = await call('cover.open_cover', '--entity', 'cover.garage', '--wait', '10');
  assert.match(result.stderr, /^usage_error: /);
  assert.equal(result.exitCode & 0xff, 252);
  assert.deepEqual(ha.urls, []);
  assert.deepEqual(fetch.requests, []);
});

test('targets and data are combined, and a target flag wins over data', async () => {
  const { call, post } = await setup();
  await call('light.turn_on', '--area', 'a', '--area', 'b', '--data', '{"x":1}');
  assert.deepEqual(JSON.parse(String(post()?.init?.body)), { x: 1, area_id: ['a', 'b'] });
  assert.deepEqual(buildServiceData({ entity: ['light.a'], data: { entity_id: 'light.b' } }), {
    entity_id: ['light.a']
  });
});

test('--entity all on its own is sent as a string', async () => {
  const { call, post } = await setup();
  const result = await call('light.turn_on', '--entity', 'all');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(String(post()?.init?.body)), { entity_id: 'all' });
  assert.deepEqual(buildServiceData({ entity: ['all', 'light.a'] }), {
    entity_id: ['all', 'light.a']
  });
});

test('a target flag naming nothing fails with not_found without calling', async () => {
  const cases = [
    ['--entity', 'light.nope', 'entity "light.nope"'],
    ['--area', 'nope', 'area "nope"'],
    ['--device', 'nope', 'device "nope"']
  ] as const;
  await Promise.all(
    cases.map(async ([flag, id, named]) => {
      const { call, post } = await setup();
      const result = await call('light.turn_on', flag, id);
      assert.equal(result.stderr, `not_found: ${named} does not exist\n`);
      assert.equal(post(), undefined);
    })
  );
});

test('a service Home Assistant does not list fails not_found without calling', async () => {
  const { call, post } = await setup();
  await Promise.all(
    ['light.nope', 'nope.nope', 'light.constructor'].map(async (id) => {
      const result = await call(id);
      assert.equal(result.stderr, `not_found: service "${id}" does not exist\n`, id);
    })
  );
  assert.equal(post(), undefined);
});

test('--response prints the response data and asks for it', async () => {
  const { call, fetch, post } = await setup();
  const response = { 'script.report': { lines: 3 } };
  fetch.respond = () => jsonResponse({ changed_states: [], service_response: response });
  const result = await call('script.report', '--response');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), response);
  assert.equal(post()?.['url'], 'https://ha.example/api/services/script/report?return_response');
});

test('a service that requires a response prints it without --response', async () => {
  const { call, fetch, post } = await setup();
  fetch.respond = () =>
    jsonResponse({ changed_states: [], service_response: { 'weather.home': { forecast: [] } } });
  const result = await call('weather.get_forecasts', '--data', '{"type":"daily"}');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { 'weather.home': { forecast: [] } });
  assert.equal(
    post()?.['url'],
    'https://ha.example/api/services/weather/get_forecasts?return_response'
  );
});

test('a rejected call fails ha_error with the message Home Assistant returned', async () => {
  const { call, fetch } = await setup();
  fetch.respond = () =>
    jsonResponse(
      { message: 'Service does not support responses. Remove return_response from request.' },
      400
    );
  const result = await call('light.turn_on', '--response');
  assert.equal(
    result.stderr,
    'ha_error: Service does not support responses. Remove return_response from request.\n'
  );
});

test('a bare 400 rejection fails ha_error hinting at get services', async () => {
  const { call, fetch } = await setup();
  fetch.respond = () => new Response('400: Bad Request', { status: 400 });
  const result = await call('light.turn_on', '--data', '{"bogus":1}');
  assert.equal(
    result.stderr,
    'ha_error: the call was rejected (HTTP 400)\nhint: See `hactl get services light.turn_on` for its fields.\n'
  );
});

test('a call Home Assistant does not answer fails timeout saying it was sent', async () => {
  const { call, fetch } = await setup();
  fetch.respond = () => {
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  };
  const result = await call('light.turn_on');
  assert.match(result.stderr, /^timeout: the call was sent, but light\.turn_on gave no answer/);
  assert.match(result.stderr, /may still be running or have succeeded/);
  assert.equal(result.stdout, '');
});

test('an unanswered homeassistant.restart hints at hactl restart', async () => {
  const { call, fetch } = await setup();
  fetch.respond = () => {
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  };
  const result = await call('homeassistant.restart');
  assert.match(result.stderr, /^timeout: the call was sent/);
  assert.match(result.stderr, /`hactl restart`/);
});

test('bad arguments fail with usage_error before connecting', async () => {
  const { call, ha, fetch } = await setup();
  const cases = [
    ['turn_on'],
    ['light.turn.on'],
    ['light.turn_on', '--data', '[1]'],
    ['light.turn_on', '--data', '{'],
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
  assert.deepEqual(fetch.requests, []);
});

test('a dry run prints the service, data and sorted targets without calling', async () => {
  const { call, ha, fetch } = await setup();
  ha.results['get_states'] = [
    state('light.group', 'on', { entity_id: ['light.member', 'light.nested'] }),
    state('light.nested', 'on', { entity_id: ['light.deep'] }),
    state('light.member', 'on'),
    state('light.deep', 'on')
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
  assert.deepEqual(fetch.requests, []);
});

test('a dry run expands an area target via extract_from_target', async () => {
  const { call, ha, sent, fetch } = await setup();
  ha.results['extract_from_target'] = {
    referenced_entities: ['light.ceiling', 'light.counter', 'media_player.tv']
  };
  const result = await call('light.turn_off', '--area', 'hall', '--dry-run');
  assert.deepEqual(result.json(), {
    service: 'light.turn_off',
    data: { area_id: ['hall'] },
    entities: ['light.ceiling', 'light.counter']
  });
  assert.deepEqual(sent('extract_from_target')?.['target'], { area_id: ['hall'] });
  assert.deepEqual(fetch.requests, []);
});

test("--entity all --dry-run lists every entity of the service's domain", async () => {
  const { call, ha } = await setup();
  ha.results['get_states'] = ['light.a', 'light.b', 'switch.b'].map((id) => state(id, 'on'));
  const result = await call('light.turn_off', '--entity', 'all', '--dry-run');
  assert.deepEqual(result.json(), {
    service: 'light.turn_off',
    data: { entity_id: 'all' },
    entities: ['light.a', 'light.b']
  });
});

test('a homeassistant dry run lists entities of every domain', async () => {
  const { call, ha } = await setup();
  ha.results['extract_from_target'] = { referenced_entities: ['light.a', 'cover.b'] };
  const result = await call('homeassistant.turn_off', '--area', 'hall', '--dry-run');
  assert.deepEqual(result.json(), {
    service: 'homeassistant.turn_off',
    data: { area_id: ['hall'] },
    entities: ['cover.b', 'light.a']
  });
});

test('a dry run without targets or data leaves out data and prints no entities', async () => {
  const { call } = await setup();
  const result = await call('light.turn_off', '--dry-run');
  assert.deepEqual(result.json(), { service: 'light.turn_off', entities: [] });
});

test('a dry run fails like a call on unknown targets and services', async () => {
  const { call, fetch } = await setup();
  const entity = await call('light.turn_on', '--entity', 'light.nope', '--dry-run');
  assert.equal(entity.stderr, 'not_found: entity "light.nope" does not exist\n');
  const service = await call('bogus.poke', '--dry-run');
  assert.equal(service.stderr, 'not_found: service "bogus.poke" does not exist\n');
  assert.deepEqual(fetch.requests, []);
});
