import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { FakeHa, FakeKeychain, hactl, tempDir } from './helpers.ts';

const entries = [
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

const issues = {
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

/** A home whose active context `home` has a token the fake HA accepts. */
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
  ha.results = { 'config_entries/get': entries, 'repairs/list_issues': issues };
  const get = (...args: string[]) => hactl(['get', ...args], { home, keychain, ha });
  return { get, ha };
}

const ids = (result: { json: () => unknown }) =>
  (result.json() as { id: string }[]).map((item) => item.id);

test('get integrations lists entries sorted by id as summaries', async () => {
  const { get } = await setup();
  const result = await get('integrations');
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

test('get integrations filters by domain and status, combined', async () => {
  const { get } = await setup();
  assert.deepEqual(ids(await get('integrations', '--domain', 'mqtt')), ['e-mqtt']);
  assert.deepEqual(ids(await get('integrations', '--status', 'loaded')), ['e-hue', 'e-mqtt']);
  assert.deepEqual(
    ids(await get('integrations', '--domain', 'hue', '--status', 'setup_error')),
    []
  );
  assert.deepEqual(ids(await get('integrations', '--domain', 'nope')), []);
});

test('get integrations <id> shows one entry in full, or not_found', async () => {
  const { get } = await setup();
  assert.deepEqual((await get('integrations', 'e-mqtt')).json(), {
    id: 'e-mqtt',
    domain: 'mqtt',
    title: 'Broker',
    state: 'loaded',
    source: 'user',
    supportsUnload: true,
    supportsReconfigure: false
  });
  const unknown = await get('integrations', 'e-nope');
  assert.equal(unknown.stdout, '');
  assert.equal(unknown.stderr, 'not_found: integration "e-nope" does not exist\n');
});

test('get repairs lists issues sorted by <domain>/<issue_id>', async () => {
  const { get } = await setup();
  assert.deepEqual((await get('repairs')).json(), [
    {
      id: 'homeassistant/old_yaml',
      domain: 'homeassistant',
      issueId: 'old_yaml',
      severity: 'critical'
    },
    {
      id: 'mqtt/broker_deprecated',
      domain: 'mqtt',
      issueId: 'broker_deprecated',
      severity: 'warning',
      isFixable: false,
      created: '2026-01-02T00:00:00Z',
      translationKey: 'dep',
      translationPlaceholders: { config: 'mqtt' }
    },
    {
      id: 'zha/radio_changed',
      domain: 'zha',
      issueId: 'radio_changed',
      severity: 'error',
      isFixable: true,
      ignored: true,
      created: '2026-01-01T00:00:00Z'
    }
  ]);
});

test('get repairs filters by domain and severity, and shows one by id', async () => {
  const { get } = await setup();
  assert.deepEqual(ids(await get('repairs', '--domain', 'mqtt')), ['mqtt/broker_deprecated']);
  assert.deepEqual(ids(await get('repairs', '--severity', 'error')), ['zha/radio_changed']);
  assert.deepEqual(ids(await get('repairs', '--severity', 'warning')), ['mqtt/broker_deprecated']);
  assert.deepEqual(ids(await get('repairs', '--domain', 'nope')), []);
  const one = await get('repairs', 'zha/radio_changed');
  assert.equal(one.exitCode, 0, one.stderr);
  assert.equal((one.json() as { ignored: boolean }).ignored, true);
  const unknown = await get('repairs', 'mqtt/nope');
  assert.equal(unknown.stdout, '');
  assert.equal(unknown.stderr, 'not_found: repairs issue "mqtt/nope" does not exist\n');
});

test('--count prints the filtered total, --limit truncates the sorted list', async () => {
  const { get } = await setup();
  assert.deepEqual((await get('integrations', '--count')).json(), { count: 3 });
  assert.deepEqual((await get('integrations', '--status', 'loaded', '--count')).json(), {
    count: 2
  });
  assert.deepEqual(ids(await get('integrations', '--limit', '2')), ['e-hue', 'e-mqtt']);
  assert.deepEqual((await get('repairs', '--count')).json(), { count: 3 });
  assert.deepEqual(ids(await get('repairs', '--limit', '1')), ['homeassistant/old_yaml']);
});

test('bad list flag combinations are a usage_error without connecting', async () => {
  const { get, ha } = await setup();
  const cases = [
    ['integrations', '--limit', '2', '--count'],
    ['integrations', 'e-mqtt', '--limit', '2'],
    ['integrations', 'e-mqtt', '--count'],
    ['integrations', '--limit', '0'],
    ['integrations', '--limit', '1.5'],
    ['integrations', '--limit', 'many'],
    ['repairs', '--limit', '2', '--count'],
    ['repairs', 'mqtt/broker_deprecated', '--count'],
    ['repairs', '--severity', 'fatal']
  ] as const;
  await Promise.all(
    cases.map(async (args) => {
      const result = await get(...args);
      assert.match(result.stderr, /^usage_error: /, args.join(' '));
      assert.equal(result.stdout, '', args.join(' '));
    })
  );
  assert.equal(ha.urls.length, 0);
});

test('integrations and repairs redact credentials, ids stay readable', async () => {
  const { get, ha } = await setup();
  ha.results['config_entries/get'] = [
    { entry_id: 'e-x', domain: 'mqtt', title: `Bearer ${ha.token}`, state: 'loaded' },
    {
      entry_id: 'e-y',
      domain: 'mqtt',
      title: 'Plain',
      state: 'setup_error',
      reason: 'password=hunter2'
    }
  ];
  const listed = (await get('integrations')).json() as { title: string; reason?: string }[];
  assert.equal(listed[0]?.title, 'Bearer REDACTED');
  assert.equal(listed[1]?.reason, 'password=hunter2');
  ha.results['repairs/list_issues'] = {
    issues: [
      {
        domain: 'mqtt',
        issue_id: 'x',
        translation_placeholders: { password: 'hunter2', url: 'https://u:p@x' }
      }
    ]
  };
  const issue = (await get('repairs', 'mqtt/x')).json() as {
    translationPlaceholders: Record<string, string>;
  };
  assert.equal(issue.translationPlaceholders['password'], 'REDACTED');
  assert.equal(issue.translationPlaceholders['url'], 'https://REDACTED@x');
});
