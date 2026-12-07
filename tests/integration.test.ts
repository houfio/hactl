import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { configHash } from '../src/config-store.ts';
import type { ContextDefinition } from '../src/contexts.ts';
import { targetFingerprint } from '../src/snapshot.ts';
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

const homeContext: ContextDefinition = {
  name: 'home',
  url: 'https://ha.example',
  install: { type: 'haos' }
};

const entry = {
  entry_id: 'e-1',
  domain: 'hue',
  title: 'Bridge',
  source: 'user',
  state: 'loaded',
  supports_unload: true,
  disabled_by: null,
  reason: null,
  num_subentries: 0,
  modified_at: 1_700_000_000.5
};

const single = (part: Record<string, unknown>) => ({ config_entry: { ...entry, ...part } });

/** The two registries the delete preview reads. */
const entities = [
  { entity_id: 'light.owned', config_entry_id: 'e-1' },
  { entity_id: 'light.on_other_device', config_entry_id: 'e-1', device_id: 'dev-other' },
  { entity_id: 'light.other', config_entry_id: 'e-2' }
];
const devices = [
  { id: 'dev-solo', config_entries: ['e-1'] },
  { id: 'dev-shared', config_entries: ['e-1', 'e-2'] },
  { id: 'dev-other', config_entries: ['e-2'] }
];

const apiPath = '/api/config/config_entries/entry';

/** A FakeFetch answering the config-entry REST endpoints; `respond` can override per test. */
function entryApi(
  overrides: FakeFetch['respond'] = () => jsonResponse({ require_restart: false })
) {
  const fetch = new FakeFetch();
  fetch.respond = (request) => {
    const { url } = request;
    if (url.startsWith(`https://ha.example${apiPath}/`)) {
      return overrides(request);
    }
    return jsonResponse({ message: 'not found' }, 404);
  };
  return fetch;
}

async function setup(fetch: FakeFetch = entryApi()) {
  const home = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'contexts.json'), JSON.stringify({ contexts: [homeContext] }));
  await writeFile(join(folder, 'config.json'), JSON.stringify({ context: 'home' }));
  const keychain = new FakeKeychain();
  const ha = new FakeHa();
  keychain.tokens.set('home', ha.token);
  ha.results = {
    ...fixtures,
    'config_entries/get_single': single({}),
    'config/entity_registry/list': entities,
    'config/device_registry/list': devices
  };
  const run = (...args: string[]) => hactl(['integration', ...args], { home, keychain, ha, fetch });
  return { run, ha, fetch };
}

const hashOf = (part: Record<string, unknown>) =>
  configHash([
    targetFingerprint(homeContext),
    'e-1',
    part['modified_at'] ?? entry.modified_at,
    part['state'] ?? entry.state,
    part['disabled_by'] ?? entry.disabled_by,
    part['removedEntities'] ?? ['light.on_other_device', 'light.owned'],
    part['removedDevices'] ?? ['dev-solo'],
    part['unlinkedDevices'] ?? ['dev-shared']
  ]);

test('reload posts to the entry endpoint and prints the reread state', async () => {
  const { run, ha, fetch } = await setup();
  const result = await run('reload', 'e-1');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { id: 'e-1', requireRestart: false, state: 'loaded' });
  const posts = fetch.requests.filter((request) => request.init?.method === 'POST');
  assert.deepEqual(
    posts.map((request) => request.url),
    [`https://ha.example${apiPath}/e-1/reload`]
  );
  assert.equal(
    ha.sent.filter((message) => message['type'] === 'config_entries/get_single').length,
    2
  );
});

test("reload passes through HA's require_restart", async () => {
  const { run } = await setup(entryApi(() => jsonResponse({ require_restart: true })));
  const result = await run('reload', 'e-1');
  assert.deepEqual(result.json(), { id: 'e-1', requireRestart: true, state: 'loaded' });
});

test('reload refuses an entry without unload support or a disabled one, without posting', async () => {
  const { run, ha, fetch } = await setup();
  ha.results['config_entries/get_single'] = single({ supports_unload: false });
  const cannotUnload = await run('reload', 'e-1');
  assert.equal(cannotUnload.exitCode, 1);
  assert.match(cannotUnload.stderr, /conflict.*does not support unloading/);
  ha.results['config_entries/get_single'] = single({ disabled_by: 'user', state: 'not_loaded' });
  const disabled = await run('reload', 'e-1');
  assert.equal(disabled.exitCode, 1);
  assert.match(disabled.stderr, /conflict.*disabled by user/);
  assert.equal(fetch.requests.length, 0);
});

test('reload fails not_found for a missing entry, without posting', async () => {
  const { run, ha, fetch } = await setup();
  ha.failures['config_entries/get_single'] = {
    code: 'not_found',
    message: 'Config entry not found'
  };
  const result = await run('reload', 'e-missing');
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, 'not_found: integration "e-missing" does not exist\n');
  assert.equal(fetch.requests.length, 0);
});

test('a get_single unauthorized fails ha_error asking for an admin token, without posting', async () => {
  const { run, ha, fetch } = await setup();
  ha.failures['config_entries/get_single'] = { code: 'unauthorized', message: 'x' };
  const result = await run('reload', 'e-1');
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^ha_error: .*needs an admin token/);
  assert.equal(fetch.requests.length, 0);
});

test('a refused reload of a working token is an admin error', async () => {
  const fetch = new FakeFetch();
  fetch.respond = ({ url, init }) => {
    if (url.endsWith('/api/config')) {
      return jsonResponse({ version: '2026.11.3', state: 'RUNNING', components: [] });
    }
    return jsonResponse({ message: 'unauthorized' }, init?.method === 'POST' ? 401 : 404);
  };
  const { run } = await setup(fetch);
  const result = await run('reload', 'e-1');
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^ha_error: .*admin token/);
});

test('reload fails ha_error when the reread entry is not loaded', async () => {
  const { run, ha } = await setup();
  let reads = 0;
  ha.onCommand = (command) => {
    if (command === 'config_entries/get_single') {
      reads += 1;
      ha.results['config_entries/get_single'] = single(
        reads === 1 ? {} : { state: 'failed_unload', reason: 'Cannot unload' }
      );
    }
  };
  const result = await run('reload', 'e-1');
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /ha_error: .*failed_unload.*Cannot unload/);
});

test('a transport failure after the reload may have been sent reports an unknown outcome', async () => {
  const fetch = new FakeFetch();
  const { run } = await setup(fetch);
  const result = await run('reload', 'e-1');
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /ha_error: .*outcome is unknown.*"loaded"/);
  assert.equal(fetch.requests.length, 1);
});

test('delete --dry-run prints the registry impact and hash without changing anything', async () => {
  const { run, fetch } = await setup();
  const result = await run('delete', 'e-1', '--dry-run');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    entry: { id: 'e-1', domain: 'hue', title: 'Bridge', state: 'loaded', source: 'user' },
    subentries: 0,
    entities: { removed: ['light.on_other_device', 'light.owned'] },
    devices: { removed: ['dev-solo'], unlinked: ['dev-shared'] },
    hash: hashOf({})
  });
  assert.equal(fetch.requests.length, 0);
});

test('the preview names an unreadable registry and gives no hash', async () => {
  const { run, ha } = await setup();
  ha.failures['config/entity_registry/list'] = { code: 'unknown_command', message: 'x' };
  const result = await run('delete', 'e-1', '--dry-run');
  assert.equal(result.exitCode, 0, result.stderr);
  const preview = result.json() as Record<string, unknown>;
  assert.deepEqual(preview['unavailable'], ['entities']);
  assert.equal(preview['hash'], undefined);
  assert.equal(preview['entities'], undefined);
  assert.deepEqual(preview['devices'], { removed: ['dev-solo'], unlinked: ['dev-shared'] });
});

test('delete needs exactly one of --dry-run or --approve, checked before connecting', async () => {
  const { run, ha } = await setup();
  await Promise.all(
    [
      ['delete', 'e-1'],
      ['delete', 'e-1', '--dry-run', '--approve', 'a'.repeat(64)],
      ['delete', 'e-1', '--approve', 'not-a-hash']
    ].map(async (args) => {
      const result = await run(...args);
      assert.equal(result.stdout, '', args.join(' '));
      assert.match(result.stderr, /^usage_error/, args.join(' '));
    })
  );
  assert.deepEqual(ha.urls, []);
});

test('delete --approve deletes and verifies the entry is gone', async () => {
  const { run, ha, fetch } = await setup();
  const hash = (await run('delete', 'e-1', '--dry-run')).json() as { hash: string };
  let reads = 0;
  ha.onCommand = (command) => {
    if (command === 'config_entries/get_single' && ++reads === 2) {
      ha.failures['config_entries/get_single'] = { code: 'not_found', message: 'gone' };
    }
  };
  const result = await run('delete', 'e-1', '--approve', hash.hash);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { id: 'e-1', requireRestart: false, verified: true });
  assert.deepEqual(
    fetch.requests.map((request) => `${request.init?.method} ${request.url}`),
    [`DELETE https://ha.example${apiPath}/e-1`]
  );
});

test('a stale approve hash fails conflict and deletes nothing', async () => {
  const { run, ha, fetch } = await setup();
  const hash = (await run('delete', 'e-1', '--dry-run')).json() as { hash: string };
  ha.results['config/entity_registry/list'] = [
    ...entities,
    { entity_id: 'light.new', config_entry_id: 'e-1' }
  ];
  const result = await run('delete', 'e-1', '--approve', hash.hash);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /conflict.*changed since the --approve hash/);
  assert.equal(fetch.requests.length, 0);
});

test('approve fails when the impact cannot be recomputed', async () => {
  const { run, ha, fetch } = await setup();
  ha.failures['config/device_registry/list'] = { code: 'unknown_command', message: 'x' };
  const result = await run('delete', 'e-1', '--approve', 'a'.repeat(64));
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ha_error.*device registry|devices registry/);
  assert.equal(fetch.requests.length, 0);
});

test('an unverifiable removal never claims verified', async () => {
  const { run, ha } = await setup();
  const hash = hashOf({});
  const present = await run('delete', 'e-1', '--approve', hash);
  assert.equal(present.exitCode, 1);
  assert.match(present.stderr, /ha_error.*still exists/);
  let reads = 0;
  ha.onCommand = (command) => {
    if (command === 'config_entries/get_single' && ++reads === 2) {
      ha.failures['config_entries/get_single'] = { code: 'unknown_command', message: 'x' };
    }
  };
  const unreadable = await run('delete', 'e-1', '--approve', hash);
  assert.equal(unreadable.exitCode, 1);
  assert.match(unreadable.stderr, /ha_error.*cannot verify/);
});

test('a transport failure on the delete reports an unknown outcome', async () => {
  const fetch = new FakeFetch();
  const { run } = await setup(fetch);
  const result = await run('delete', 'e-1', '--approve', hashOf({}));
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /ha_error: .*outcome is unknown.*"loaded"/);
});

test('a delete of a missing entry is not_found', async () => {
  const { run, ha, fetch } = await setup();
  ha.failures['config_entries/get_single'] = { code: 'not_found', message: 'x' };
  const result = await run('delete', 'e-missing', '--dry-run');
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, 'not_found: integration "e-missing" does not exist\n');
  assert.equal(fetch.requests.length, 0);
});
