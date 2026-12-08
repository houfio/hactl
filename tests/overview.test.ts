import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { FakeHa, FakeKeychain, FakeSsh, haFixtures, hactl, tempDir } from './helpers.ts';

const fixtures = await haFixtures();

const entries = [
  { entry_id: 'e-hue', domain: 'hue', title: 'Hue bridge', state: 'loaded' },
  {
    entry_id: 'e-mqtt',
    domain: 'mqtt',
    title: 'Broker',
    state: 'setup_error',
    reason: 'cannot connect'
  },
  { entry_id: 'e-off', domain: 'zha', title: 'Zigbee', state: 'setup_error', disabled_by: 'user' }
];

const issues = {
  issues: [
    { domain: 'hue', issue_id: 'bulb_gone', severity: 'warning' },
    { domain: 'mqtt', issue_id: 'broker', severity: 'error' },
    { domain: 'ha', issue_id: 'old', severity: 'critical', ignored: true }
  ]
};

/** A home whose active context `home` has a token the fake HA accepts, with the standard registries. */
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
    ...fixtures,
    get_config: { version: '2026.12.0', state: 'RUNNING' },
    'config_entries/get': entries,
    'repairs/list_issues': issues
  };
  ha.logs = ['INFO boot done', 'WARNING hue bridge slow', 'ERROR mqtt failed password=hunter2'];
  const ssh = new FakeSsh();
  const overview = (...args: string[]) => hactl(['overview', ...args], { home, keychain, ha, ssh });
  return { overview, ha, ssh };
}

test('overview snapshots a healthy instance without any SSH call', async () => {
  const { overview, ssh } = await setup();
  const result = await overview();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    version: '2026.12.0',
    state: 'RUNNING',
    counts: { entities: 7, devices: 2, areas: 3, floors: 2, labels: 2, services: 3 },
    domains: [
      { domain: 'automation', total: 2 },
      { domain: 'light', total: 1 },
      { domain: 'script', total: 1 },
      { domain: 'sensor', total: 2 },
      { domain: 'switch', total: 1 }
    ],
    unhealthyIntegrations: [
      {
        id: 'e-mqtt',
        domain: 'mqtt',
        title: 'Broker',
        state: 'setup_error',
        reason: 'cannot connect'
      }
    ],
    repairs: { total: 2, bySeverity: { error: 1, warning: 1 } },
    unavailableEntities: [],
    recentErrors: ['WARNING hue bridge slow', 'ERROR mqtt failed password=REDACTED']
  });
  assert.deepEqual(ssh.calls, []);
});

test('overview counts unavailable and unknown states per domain', async () => {
  const { overview, ha } = await setup();
  ha.results['get_states'] = [
    { entity_id: 'light.hall', state: 'on', attributes: {}, last_changed: '2026' },
    { entity_id: 'light.attic', state: 'unavailable', attributes: {}, last_changed: '2026' },
    { entity_id: 'light.basement', state: 'unknown', attributes: {}, last_changed: '2026' }
  ];
  assert.deepEqual((await overview()).json(), {
    version: '2026.12.0',
    state: 'RUNNING',
    counts: { entities: 3, devices: 2, areas: 3, floors: 2, labels: 2, services: 3 },
    domains: [{ domain: 'light', total: 3, unavailable: 1, unknown: 1 }],
    unhealthyIntegrations: [
      {
        id: 'e-mqtt',
        domain: 'mqtt',
        title: 'Broker',
        state: 'setup_error',
        reason: 'cannot connect'
      }
    ],
    repairs: { total: 2, bySeverity: { error: 1, warning: 1 } },
    unavailableEntities: ['light.attic'],
    recentErrors: ['WARNING hue bridge slow', 'ERROR mqtt failed password=REDACTED']
  });
});

test('overview omits refused sections and names them in unavailable', async () => {
  const { overview, ha } = await setup();
  ha.failures['config_entries/get'] = { code: 'unauthorized', message: 'denied' };
  ha.failures['repairs/list_issues'] = { code: 'unknown_command', message: 'Unknown command.' };
  const result = (await overview()).json() as Record<string, unknown>;
  assert.equal('unhealthyIntegrations' in result, false);
  assert.equal('repairs' in result, false);
  assert.deepEqual(result['unavailable'], ['integrations', 'repairs']);
});

test('overview prints repairs total 0 without bySeverity', async () => {
  const { overview, ha } = await setup();
  ha.results['repairs/list_issues'] = { issues: [{ domain: 'ha', issue_id: 'x', ignored: true }] };
  assert.deepEqual((await overview()).json(), {
    version: '2026.12.0',
    state: 'RUNNING',
    counts: { entities: 7, devices: 2, areas: 3, floors: 2, labels: 2, services: 3 },
    domains: [
      { domain: 'automation', total: 2 },
      { domain: 'light', total: 1 },
      { domain: 'script', total: 1 },
      { domain: 'sensor', total: 2 },
      { domain: 'switch', total: 1 }
    ],
    unhealthyIntegrations: [
      {
        id: 'e-mqtt',
        domain: 'mqtt',
        title: 'Broker',
        state: 'setup_error',
        reason: 'cannot connect'
      }
    ],
    repairs: { total: 0 },
    unavailableEntities: [],
    recentErrors: ['WARNING hue bridge slow', 'ERROR mqtt failed password=REDACTED']
  });
});

test('overview bounds the health lists with --limit', async () => {
  const { overview, ha } = await setup();
  ha.results['get_states'] = [
    { entity_id: 'sensor.c', state: 'unavailable', attributes: {}, last_changed: '2026' },
    { entity_id: 'light.a', state: 'unavailable', attributes: {}, last_changed: '2026' }
  ];
  const result = (await overview('--limit', '1')).json() as Record<string, unknown>;
  assert.deepEqual(result['unavailableEntities'], ['light.a']);
  assert.deepEqual(result['recentErrors'], ['ERROR mqtt failed password=REDACTED']);
});

test('overview omits recentErrors and names logs when the Core log is refused', async () => {
  const { overview, ha } = await setup();
  ha.failures['system_log/subscribe_raw'] = { code: 'unauthorized', message: 'Unauthorized' };
  const result = (await overview()).json() as Record<string, unknown>;
  assert.equal('recentErrors' in result, false);
  assert.deepEqual(result['unavailable'], ['logs']);
});

test('overview redacts an integration error reason containing the token', async () => {
  const { overview, ha } = await setup();
  ha.results['config_entries/get'] = [
    {
      entry_id: 'e-mqtt',
      domain: 'mqtt',
      title: 'Broker',
      state: 'setup_error',
      reason: `cannot connect with ${ha.token}`
    }
  ];
  const result = await overview();
  assert.equal(result.stdout.includes(ha.token), false);
  assert.match(result.stdout, /REDACTED/);
});
