import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { hactl, jsonResponse, setup as baseSetup, tempDir } from './helpers.ts';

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
async function diagSetup() {
  const env = await baseSetup();
  const { ha } = env;
  const { keychain } = env;
  const { home } = env;
  ha.results = { 'config_entries/get': entries, 'repairs/list_issues': issues };
  const get = (...args: string[]) => hactl(['get', ...args], { home, keychain, ha });
  return { get, ha };
}

const ids = (result: { json: () => unknown }) =>
  (result.json() as { id: string }[]).map((item) => item.id);

test('get integrations lists entries sorted by id as summaries', async () => {
  const { get } = await diagSetup();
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

test('get integrations <id> shows one entry in full, or not_found', async () => {
  const { get } = await diagSetup();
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

test('--count prints the filtered total, --limit truncates the sorted list', async () => {
  const { get } = await diagSetup();
  assert.deepEqual((await get('integrations', '--count')).json(), { count: 3 });
  assert.deepEqual((await get('integrations', '--status', 'loaded', '--count')).json(), {
    count: 2
  });
  assert.deepEqual(ids(await get('integrations', '--limit', '2')), ['e-hue', 'e-mqtt']);
  assert.deepEqual((await get('repairs', '--count')).json(), { count: 3 });
  assert.deepEqual(ids(await get('repairs', '--limit', '1')), ['homeassistant/old_yaml']);
});

test('bad list flag combinations are a usage_error without connecting', async () => {
  const { get, ha } = await diagSetup();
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

const apiConfig = JSON.parse(
  await readFile(new URL('fixtures/api-config.json', import.meta.url), 'utf8')
) as { components: string[] };
const withConfig = { ...apiConfig, components: [...apiConfig.components, 'config'] };

/** A home whose active context `home` has a token; `respond` answers both requests. */
async function checkSetup(env: Readonly<Record<string, string>> = {}) {
  const { run, fetch } = await baseSetup();
  const check = (...args: string[]) => run(['check', ...args], undefined, { env: { ...env } });
  const valid = (body: unknown = { result: 'valid', errors: null, warnings: null }) => {
    fetch.respond = (request) =>
      request.url.endsWith('/api/config') ? jsonResponse(withConfig) : jsonResponse(body);
  };
  return { check, fetch, valid };
}

test('a valid configuration prints {"valid": true} and the check is a POST', async () => {
  const { check, fetch, valid } = await checkSetup();
  valid();
  const result = await check();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { valid: true });
  assert.equal(fetch.requests.length, 2);
  const post = fetch.requests[1];
  assert.equal(post?.url, 'https://ha.example/api/config/core/check_config');
  assert.equal(post?.init?.method, 'POST');
  assert.deepEqual(post?.init?.headers, { Authorization: 'Bearer abc.def.ghi' });
});

test('an invalid configuration is config_invalid with empty stdout', async () => {
  const { check, valid } = await checkSetup();
  valid({
    result: 'invalid',
    errors: 'bad config: mqtt section is missing',
    warnings: null
  });
  const result = await check();
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, '');
  assert.match(
    result.stderr,
    /^config_invalid: the configuration is not valid: bad config: mqtt section is missing\n/
  );
  assert.match(result.stderr, /hint: Fix the YAML configuration and run `hactl check` again\./);
});

test('a non-admin token gets ha_error for a 401 on the check itself', async () => {
  const { check, fetch } = await checkSetup();
  fetch.respond = (request) =>
    request.url.endsWith('/api/config')
      ? jsonResponse(withConfig)
      : new Response('', { status: 401 });
  const result = await check();
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^ha_error: .*admin/);
  assert.match(result.stderr, /hint: Store an admin token with `hactl ctx token-set home`/);
});

test('an instance without the config component fails without sending the check', async () => {
  const { check, fetch } = await checkSetup();
  fetch.respond = () => jsonResponse(apiConfig);
  const result = await check();
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^ha_error: .*`config`/);
  assert.equal(fetch.requests.length, 1);
});

test('a check without an answer within 60 seconds is a timeout', async () => {
  const { check, fetch } = await checkSetup();
  fetch.respond = (request) => {
    if (request.url.endsWith('/api/config')) {
      return jsonResponse(withConfig);
    }
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  };
  const result = await check();
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^timeout: .*check_config.*60 seconds/);
});

test('get repairs filters by domain and severity, and shows one by id', async () => {
  const { get } = await diagSetup();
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

test('a valid configuration with warnings prints them', async () => {
  const { check, valid } = await checkSetup();
  valid({
    result: 'valid',
    errors: null,
    warnings: 'Home Assistant Yellow: uses_board'
  });
  const result = await check();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    valid: true,
    warnings: 'Home Assistant Yellow: uses_board'
  });
});

test('check --help names the follow-on commands', async () => {
  const result = await hactl(['check', '--help'], { home: await tempDir() });
  assert.equal(result.exitCode, 0);
  for (const next of ['homeassistant.reload_all', 'automation.reload', 'homeassistant.restart']) {
    assert.match(result.stdout, new RegExp(next.replaceAll('.', '\\.')));
  }
});

test('get integrations <id> --diagnostics prints the entry download unchanged', async () => {
  const download = {
    data: {
      node_1: { available: true, attributes: { '0/40/6': 'Bedroom light' } },
      node_7: { available: false, attributes: { '1/89/0': 'Thermostat' } }
    },
    issues: []
  };
  const { run, ha, store } = await baseSetup();
  ha.results = {
    'config_entries/get': [
      { entry_id: 'e-matter', domain: 'matter', title: 'Matter', state: 'loaded' }
    ]
  };
  store.diagnosticsSupport = [{ domain: 'matter', handlers: { config_entry: true, device: true } }];
  store.diagnostics['e-matter'] = download;
  const result = await run(['get', 'integrations', 'e-matter', '--diagnostics']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), download);
});

test('an entry whose integration offers no diagnostics fails not_found', async () => {
  const { run, ha, store } = await baseSetup();
  ha.results = {
    'config_entries/get': [{ entry_id: 'e-hue', domain: 'hue', title: 'Hue', state: 'loaded' }]
  };
  store.diagnosticsSupport = [{ domain: 'matter', handlers: { config_entry: true, device: true } }];
  const result = await run(['get', 'integrations', 'e-hue', '--diagnostics']);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'not_found: integration "e-hue" offers no diagnostics\n');
});

test('get devices <id> --diagnostics prints one item per offering entry', async () => {
  const download = { data: { node: { attributes: { '0/40/6': 'Bedroom light' } } } };
  const { run, ha, store } = await baseSetup();
  ha.results = {
    'config/device_registry/list': [
      { id: 'd-matter', name: 'Bedroom light', config_entries: ['e-matter'] }
    ],
    'config_entries/get': [
      { entry_id: 'e-matter', domain: 'matter', title: 'Matter', state: 'loaded' }
    ]
  };
  store.diagnosticsSupport = [{ domain: 'matter', handlers: { config_entry: true, device: true } }];
  store.diagnostics['e-matter/d-matter'] = download;
  const result = await run(['get', 'devices', 'd-matter', '--diagnostics']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [{ entry: 'e-matter', domain: 'matter', diagnostics: download }]);
});

test('a device with no entry offering device diagnostics fails not_found', async () => {
  const { run, ha, store } = await baseSetup();
  ha.results = {
    'config/device_registry/list': [{ id: 'd-hue', name: 'Hue lamp', config_entries: ['e-hue'] }],
    'config_entries/get': [{ entry_id: 'e-hue', domain: 'hue', title: 'Hue', state: 'loaded' }]
  };
  store.diagnosticsSupport = [{ domain: 'matter', handlers: { config_entry: true, device: true } }];
  const result = await run(['get', 'devices', 'd-hue', '--diagnostics']);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'not_found: device "d-hue" offers no diagnostics\n');
});

test('--diagnostics without an ID is a usage_error without connecting', async () => {
  const { run, ha } = await baseSetup();
  const cases = [
    ['get', 'integrations', '--diagnostics'],
    ['get', 'devices', '--diagnostics']
  ] as const;
  await Promise.all(
    cases.map(async (args) => {
      const result = await run(args);
      assert.match(result.stderr, /^usage_error: /, args.join(' '));
      assert.equal(result.stdout, '', args.join(' '));
    })
  );
  assert.equal(ha.urls.length, 0);
});

test('--diagnostics combined with a filter is a usage_error without connecting', async () => {
  const { run, ha } = await baseSetup();
  const cases = [
    ['get', 'devices', 'd1', '--diagnostics', '--area', 'kitchen'],
    ['get', 'integrations', 'e1', '--diagnostics', '--domain', 'mqtt'],
    ['get', 'integrations', 'e1', '--diagnostics', '--limit', '1']
  ] as const;
  await Promise.all(
    cases.map(async (args) => {
      const result = await run(args);
      assert.match(result.stderr, /^usage_error: /, args.join(' '));
      assert.equal(result.stdout, '', args.join(' '));
    })
  );
  assert.equal(ha.urls.length, 0);
});
