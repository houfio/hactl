import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { FakeHa, FakeKeychain, FakeSsh, hactl, tempDir } from './helpers.ts';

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
    call_service: { context: { id: 'call' }, response: { 'weather.home': { forecast: [] } } },
    get_services: {
      light: { turn_on: {}, turn_off: {} },
      script: { report: { response: { optional: true } } },
      weather: { get_forecasts: { response: { optional: false } } }
    },
    get_states: [],
    'config/entity_registry/list': ['cover.named', 'light.a'].map((id) => ({ entity_id: id })),
    'config/area_registry/list': ['a', 'b', 'hall'].map((id) => ({ area_id: id, name: id })),
    'config/device_registry/list': [{ id: 'dev' }]
  };
  const ssh = new FakeSsh();
  const query = (...args: string[]) => hactl(['query', ...args], { home, keychain, ha, ssh });
  const sent = (type: string) => ha.sent.find((message) => message['type'] === type);
  return { query, ha, ssh, sent };
}

test('prints the response of a service that requires one, without SSH', async () => {
  const { query, sent, ssh } = await setup();
  const result = await query(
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

test('refuses every other service without calling it', async () => {
  const { query, sent } = await setup();
  const results = await Promise.all(
    ['light.turn_off', 'script.report'].map(async (id) => [id, await query(id)] as const)
  );
  for (const [id, result] of results) {
    assert.match(result.stderr, /^usage_error: /);
    assert.ok(
      result.stderr.startsWith(`usage_error: "${id}" is not marked as requiring a response\n`)
    );
    assert.ok(result.stderr.endsWith(`hint: Run it with \`hactl call ${id}\`.\n`));
    assert.equal(result.exitCode & 0xff, 252);
  }
  assert.equal(sent('call_service'), undefined);
});

test('an unknown service or target is not_found without calling', async () => {
  const { query, sent } = await setup();
  const cases = [
    [['light.nope'], 'service "light.nope"'],
    [['nope.nope'], 'service "nope.nope"'],
    [['light.constructor'], 'service "light.constructor"'],
    [['weather.get_forecasts', '--entity', 'weather.nope'], 'entity "weather.nope"']
  ] as const;
  await Promise.all(
    cases.map(async ([args, named]) => {
      const result = await query(...args);
      assert.equal(result.stderr, `not_found: ${named} does not exist\n`);
    })
  );
  assert.equal(sent('call_service'), undefined);
});

test('nothing is called when the service list cannot be read', async () => {
  const { query, ha, sent } = await setup();
  ha.failures['get_services'] = 'boom';
  const result = await query('weather.get_forecasts');
  assert.equal(result.stderr, 'ha_error: get_services failed: boom\n');
  assert.equal(sent('call_service'), undefined);
});

test('--wait and --response are not accepted', async () => {
  const { query, ha } = await setup();
  const results = await Promise.all([
    query('weather.get_forecasts', '--wait', '5'),
    query('weather.get_forecasts', '--response')
  ]);
  for (const result of results) {
    assert.match(result.stderr, /^usage_error: /);
  }
  assert.deepEqual(ha.urls, []);
});

test("responses and HA's errors are redacted and explained", async () => {
  const { query, ha } = await setup();
  ha.results['call_service'] = { context: { id: 'call' }, response: { password: 'x' } };
  assert.deepEqual((await query('weather.get_forecasts')).json(), { password: 'REDACTED' });
  ha.failures['call_service'] = { code: 'invalid_format', message: 'bad https://u:p@host/' };
  assert.equal(
    (await query('weather.get_forecasts')).stderr,
    'ha_error: call_service failed: bad https://REDACTED@host/\nhint: See `hactl get services weather.get_forecasts` for its fields.\n'
  );
});
