import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { FakeHa, FakeKeychain, haFixtures, hactl, tempDir } from './helpers.ts';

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
  readonly unavailable?: readonly string[];
  readonly unhealthyIntegrations?: readonly { readonly id: string }[];
  readonly unavailableEntities?: readonly string[];
  readonly recentErrors?: readonly string[];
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
  const diagnose = (...args: string[]) => hactl(['diagnose', ...args], { home, keychain, ha });
  return { diagnose, ha };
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

test('diagnose with no target triages the instance', async () => {
  const { diagnose, ha } = await setup();
  ha.results['get_states'] = [
    { entity_id: 'light.b', state: 'on', attributes: {}, last_changed: '2026-01-01T00:00:00Z' },
    {
      entity_id: 'sensor.c',
      state: 'unavailable',
      attributes: {},
      last_changed: '2026-01-01T00:00:00Z'
    },
    {
      entity_id: 'light.a',
      state: 'unavailable',
      attributes: {},
      last_changed: '2026-01-01T00:00:00Z'
    }
  ];
  const bundle = (await diagnose()).json() as Bundle;
  assert.deepEqual(
    bundle.unhealthyIntegrations?.map((entry) => entry.id),
    ['e-mqtt']
  );
  assert.deepEqual(bundle.unavailableEntities, ['light.a', 'sensor.c']);
  assert.deepEqual(
    bundle.repairs?.map((issue) => issue.id),
    ['hue/bulb_gone']
  );
  assert.deepEqual(bundle.recentErrors, [
    'WARNING hue bridge slow',
    'ERROR mqtt failed password=REDACTED'
  ]);
});

test('--limit caps each instance section and the log lines', async () => {
  const { diagnose, ha } = await setup();
  ha.results['get_states'] = [
    {
      entity_id: 'light.a',
      state: 'unavailable',
      attributes: {},
      last_changed: '2026-01-01T00:00:00Z'
    },
    {
      entity_id: 'sensor.c',
      state: 'unavailable',
      attributes: {},
      last_changed: '2026-01-01T00:00:00Z'
    }
  ];
  const bundle = (await diagnose('--limit', '1')).json() as Bundle;
  assert.deepEqual(bundle.unavailableEntities, ['light.a']);
  assert.equal(bundle.recentErrors?.length, 1);
  const entity = (await diagnose('light.kitchen', '--limit', '2')).json() as Bundle;
  assert.deepEqual(entity.logs, ['WARNING hue bridge slow', 'ERROR mqtt failed password=REDACTED']);
});

test('a non-admin token gets logs omitted with "unavailable": ["logs"]', async () => {
  const { diagnose, ha } = await setup();
  ha.failures['system_log/subscribe_raw'] = { code: 'unauthorized', message: 'Unauthorized' };
  const bundle = (await diagnose()).json() as Bundle;
  assert.equal('recentErrors' in bundle, false);
  assert.deepEqual(bundle.unavailable, ['logs']);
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
