import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  FakeFetch,
  FakeHa,
  FakeKeychain,
  haFixtures,
  hactl,
  jsonResponse,
  tempDir
} from './helpers.ts';

const fixtures = await haFixtures();

interface Bundle {
  readonly entity?: { readonly id: string; readonly integration?: string };
  readonly device?: { readonly id: string };
  readonly integration?: {
    readonly domain: string;
    readonly entries: readonly { readonly id: string }[];
  };
  readonly repairs?: readonly { readonly id: string }[];
  readonly related?: Readonly<Record<string, readonly string[]>>;
  readonly logs?: readonly string[];
  readonly diagnostics?: readonly {
    readonly entry: string;
    readonly domain: string;
    readonly data: unknown;
    readonly issues?: unknown;
  }[];
  readonly unavailable?: readonly string[];
}

const entries = [
  {
    entry_id: 'e-hue',
    domain: 'hue',
    title: 'Hue bridge',
    state: 'loaded',
    source: 'user',
    supports_unload: true
  },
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
    { domain: 'hue', issue_id: 'bulb_gone', severity: 'warning', is_fixable: false },
    { domain: 'mqtt', issue_id: 'broker', severity: 'error', ignored: true }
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
    'config_entries/get': entries,
    'repairs/list_issues': issues,
    'search/related': {}
  };
  ha.logs = ['INFO boot done', 'WARNING hue bridge slow', 'ERROR mqtt failed password=hunter2'];
  const fetch = new FakeFetch();
  const diagnose = (...args: string[]) =>
    hactl(['diagnose', ...args], { home, keychain, ha, fetch });
  return { diagnose, ha, fetch };
}

test('diagnose <entity> prints the entity bundle', async () => {
  const { diagnose, ha } = await setup();
  ha.results['search/related'] = {
    device: ['dev-kitchen'],
    config_entry: ['e-hue'],
    integration: ['hue']
  };
  const result = await diagnose('light.kitchen');
  assert.equal(result.exitCode, 0, result.stderr);
  const bundle = result.json() as Bundle;
  assert.equal(bundle.entity?.id, 'light.kitchen');
  assert.equal(bundle.entity?.integration, 'hue');
  assert.equal(bundle.device?.id, 'dev-kitchen');
  assert.equal(bundle.integration?.domain, 'hue');
  assert.deepEqual(
    bundle.integration?.entries.map((entry) => entry.id),
    ['e-hue']
  );
  assert.deepEqual(
    bundle.repairs?.map((issue) => issue.id),
    ['hue/bulb_gone']
  );
  assert.deepEqual(bundle.related, {
    config_entry: ['e-hue'],
    device: ['dev-kitchen'],
    integration: ['hue']
  });
  assert.deepEqual(bundle.logs, [
    'INFO boot done',
    'WARNING hue bridge slow',
    'ERROR mqtt failed password=REDACTED'
  ]);
  assert.equal('unavailable' in bundle, false);
  assert.ok(
    ha.sent.some(
      (message) =>
        message['type'] === 'system_log/subscribe_raw' && message['integration'] === 'hue'
    )
  );
});

test('diagnose --device prints the device bundle', async () => {
  const { diagnose, ha } = await setup();
  ha.results['search/related'] = {
    entity: ['sensor.hall_temp', 'light.kitchen'],
    config_entry: ['e-hue']
  };
  const bundle = (await diagnose('--device', 'dev-kitchen')).json() as Bundle;
  assert.equal('entity' in bundle, false);
  assert.equal(bundle.device?.id, 'dev-kitchen');
  assert.equal(bundle.integration?.domain, 'hue');
  assert.deepEqual(bundle.related, {
    config_entry: ['e-hue'],
    entity: ['light.kitchen', 'sensor.hall_temp']
  });
});

test('diagnose --integration prints the integration bundle', async () => {
  const { diagnose, ha } = await setup();
  ha.results['search/related'] = { entity: ['sensor.b', 'sensor.a'] };
  const bundle = (await diagnose('--integration', 'mqtt')).json() as Bundle;
  assert.equal('entity' in bundle, false);
  assert.equal('device' in bundle, false);
  assert.deepEqual(bundle.integration, {
    domain: 'mqtt',
    entries: [
      {
        id: 'e-mqtt',
        domain: 'mqtt',
        title: 'Broker',
        state: 'setup_error',
        reason: 'cannot connect'
      }
    ]
  });
  assert.deepEqual(
    bundle.repairs?.map((issue) => issue.id),
    ['mqtt/broker']
  );
  assert.deepEqual(bundle.related, { entity: ['sensor.a', 'sensor.b'] });
});

test('diagnose with no target fails with usage_error pointing to overview', async () => {
  const { diagnose, ha } = await setup();
  const result = await diagnose();
  assert.match(result.stderr, /^usage_error: /);
  assert.match(result.stderr, /hactl overview/);
  assert.equal(result.stdout, '');
  assert.equal(ha.urls.length, 0);
});

test('--limit caps the log lines', async () => {
  const { diagnose } = await setup();
  const entity = (await diagnose('light.kitchen', '--limit', '2')).json() as Bundle;
  assert.deepEqual(entity.logs, ['WARNING hue bridge slow', 'ERROR mqtt failed password=REDACTED']);
});

test('a non-admin token gets logs omitted with "unavailable": ["logs"]', async () => {
  const { diagnose, ha } = await setup();
  ha.failures['system_log/subscribe_raw'] = { code: 'unauthorized', message: 'Unauthorized' };
  const entity = (await diagnose('light.kitchen')).json() as Bundle;
  assert.equal('logs' in entity, false);
  assert.deepEqual(entity.unavailable, ['logs']);
});

test('an unsupported sub-read is omitted and named in "unavailable"', async () => {
  const { diagnose, ha } = await setup();
  ha.failures['search/related'] = { code: 'unknown_command', message: 'Unknown command.' };
  ha.failures['repairs/list_issues'] = { code: 'unknown_command', message: 'Unknown command.' };
  const bundle = (await diagnose('light.kitchen')).json() as Bundle;
  assert.equal('related' in bundle, false);
  assert.equal('repairs' in bundle, false);
  assert.deepEqual(bundle.unavailable, ['related', 'repairs']);
});

const offered = (domain: string, configEntry: boolean, device: boolean) => ({
  domain,
  handlers: { config_entry: configEntry, device }
});

const download = (data: unknown, reported?: unknown) => ({
  home_assistant: { version: '2026.1.0' },
  custom_components: { shady: { version: '1.0' } },
  integration_manifest: { domain: 'hue' },
  setup_times: {},
  data,
  ...(reported === undefined ? {} : { issues: reported })
});

test("diagnose --integration --diagnostics adds each entry's diagnostics", async () => {
  const { diagnose, ha, fetch } = await setup();
  ha.results['diagnostics/list'] = [offered('hue', true, false), offered('mqtt', false, false)];
  ha.results['config_entries/get'] = [
    ...entries,
    { entry_id: 'e-hue2', domain: 'hue', title: 'Second bridge', state: 'loaded' }
  ];
  fetch.respond = ({ url }) =>
    url.endsWith('/api/diagnostics/config_entry/e-hue')
      ? jsonResponse(
          download({ bridge: { api_key: 'hue-secret', model: 'BSB002' } }, [
            { issue_id: 'bulb_gone' }
          ])
        )
      : url.endsWith('/api/diagnostics/config_entry/e-hue2')
        ? jsonResponse(download({ empty: true }))
        : jsonResponse({ message: 'nope' }, 404);
  const bundle = (await diagnose('--integration', 'hue', '--diagnostics')).json() as Bundle;
  assert.deepEqual(bundle.diagnostics, [
    {
      entry: 'e-hue',
      domain: 'hue',
      data: { bridge: { api_key: 'REDACTED', model: 'BSB002' } },
      issues: [{ issue_id: 'bulb_gone' }]
    },
    { entry: 'e-hue2', domain: 'hue', data: { empty: true } }
  ]);
  assert.equal('unavailable' in bundle, false);
});

test('diagnose --device --diagnostics adds the device diagnostics of its entries', async () => {
  const { diagnose, ha, fetch } = await setup();
  ha.results['diagnostics/list'] = [offered('hue', true, true)];
  ha.results['config_entries/get'] = [
    ...entries,
    { entry_id: 'c1', domain: 'hue', title: 'Hue bridge', state: 'loaded' }
  ];
  fetch.respond = ({ url }) =>
    url.endsWith('/api/diagnostics/config_entry/c1/device/dev-kitchen')
      ? jsonResponse(download({ device: { serial: 'a1b2' } }))
      : jsonResponse({ message: 'nope' }, 404);
  const bundle = (await diagnose('--device', 'dev-kitchen', '--diagnostics')).json() as Bundle;
  assert.deepEqual(bundle.diagnostics, [
    { entry: 'c1', domain: 'hue', data: { device: { serial: 'a1b2' } } }
  ]);
  assert.equal('unavailable' in bundle, false);
  assert.ok(
    fetch.requests.some((request) =>
      request.url.endsWith('/api/diagnostics/config_entry/c1/device/dev-kitchen')
    )
  );
});

test('--diagnostics skips a device entry whose domain offers no device handler', async () => {
  const { diagnose, ha, fetch } = await setup();
  ha.results['diagnostics/list'] = [offered('matter', true, false)];
  ha.results['config_entries/get'] = [
    ...entries,
    { entry_id: 'c3', domain: 'matter', title: 'Matter', state: 'loaded' }
  ];
  const bundle = (await diagnose('--device', 'dev-plug', '--diagnostics')).json() as Bundle;
  assert.equal('diagnostics' in bundle, false);
  assert.deepEqual(bundle.unavailable, ['diagnostics']);
  assert.equal(fetch.requests.length, 0);
});

test('--diagnostics with an entity target fails usage_error without connecting', async () => {
  const { diagnose, ha, fetch } = await setup();
  const result = await diagnose('light.kitchen', '--diagnostics');
  assert.match(result.stderr, /^usage_error: /);
  assert.match(result.stderr, /--device/);
  assert.equal(result.stdout, '');
  assert.equal(ha.urls.length, 0);
  assert.equal(fetch.requests.length, 0);
});

test('--diagnostics names unsupported integrations and refused reads in "unavailable"', async () => {
  const { diagnose, ha, fetch } = await setup();
  ha.results['diagnostics/list'] = [offered('mqtt', false, false)];
  let bundle = (await diagnose('--integration', 'mqtt', '--diagnostics')).json() as Bundle;
  assert.equal('diagnostics' in bundle, false);
  assert.deepEqual(bundle.unavailable, ['diagnostics']);
  assert.equal(fetch.requests.length, 0);

  ha.results['diagnostics/list'] = [offered('hue', true, true)];
  fetch.respond = () => new Response('nope', { status: 401 });
  bundle = (await diagnose('--integration', 'hue', '--diagnostics')).json() as Bundle;
  assert.equal('diagnostics' in bundle, false);
  assert.deepEqual(bundle.unavailable, ['diagnostics']);

  ha.failures['diagnostics/list'] = { code: 'unauthorized', message: 'Unauthorized' };
  bundle = (await diagnose('--integration', 'hue', '--diagnostics')).json() as Bundle;
  assert.equal('diagnostics' in bundle, false);
  assert.deepEqual(bundle.unavailable, ['diagnostics']);
});

test('without --diagnostics no diagnostics are read', async () => {
  const { diagnose, ha, fetch } = await setup();
  const bundle = (await diagnose('--integration', 'hue')).json() as Bundle;
  assert.equal('diagnostics' in bundle, false);
  assert.equal('unavailable' in bundle, false);
  assert.equal(fetch.requests.length, 0);
  assert.ok(ha.sent.every((message) => message['type'] !== 'diagnostics/list'));
});

test('conflicting targets are a usage_error without connecting', async () => {
  const { diagnose, ha } = await setup();
  await Promise.all(
    [
      ['light.kitchen', '--device', 'dev-kitchen'],
      ['light.kitchen', '--integration', 'hue'],
      ['--device', 'dev-kitchen', '--integration', 'hue']
    ].map(async (args) => {
      const result = await diagnose(...args);
      assert.match(result.stderr, /^usage_error: /, args.join(' '));
      assert.equal(result.stdout, '');
    })
  );
  assert.equal(ha.urls.length, 0);
});

test('unknown targets are not_found', async () => {
  const { diagnose } = await setup();
  assert.equal(
    (await diagnose('light.nope')).stderr,
    'not_found: entity "light.nope" does not exist\n'
  );
  assert.equal(
    (await diagnose('--device', 'dev-nope')).stderr,
    'not_found: device "dev-nope" does not exist\n'
  );
  assert.equal(
    (await diagnose('--integration', 'zwave')).stderr,
    'not_found: integration "zwave" does not exist\n'
  );
});
