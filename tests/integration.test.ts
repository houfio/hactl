import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { configHash } from '../src/config-store.ts';
import type { ContextDefinition } from '../src/contexts.ts';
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
  supports_reconfigure: true,
  disabled_by: null,
  reason: null,
  num_subentries: 0,
  modified_at: 1_700_000_000.5
};

const single = (part: Record<string, unknown>) => ({ config_entry: { ...entry, ...part } });

/** The entry as `get integrations <id>` prints it — the file form that is hashed. */
const entryForm = {
  id: 'e-1',
  domain: 'hue',
  title: 'Bridge',
  state: 'loaded',
  source: 'user',
  supportsUnload: true,
  supportsReconfigure: true
};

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
  const run = (...args: string[]) => hactl(['apply', ...args], { home, keychain, ha, fetch });
  return { run, ha, fetch };
}

test('apply integration accepts only --delete, checked before connecting', async () => {
  const { run, ha } = await setup();
  await Promise.all(
    [
      ['integration', 'e-1'],
      ['integration', 'e-1', '--file', '-'],
      ['integration', 'e-1', '--delete', '--file', '-'],
      ['integration', 'e-1', '--delete', '--if-hash', 'not-a-hash']
    ].map(async (args) => {
      const result = await run(...args);
      assert.equal(result.stdout, '', args.join(' '));
      assert.match(result.stderr, /^usage_error/, args.join(' '));
    })
  );
  assert.deepEqual(ha.urls, []);
});

test('delete --dry-run prints the entry, its registry impact and hash without changing anything', async () => {
  const { run, fetch } = await setup();
  const result = await run('integration', 'e-1', '--delete', '--dry-run');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    operation: 'delete',
    kind: 'integration',
    id: 'e-1',
    hash: configHash(entryForm),
    diff: {
      entities: { removed: ['light.on_other_device', 'light.owned'] },
      devices: { removed: ['dev-solo'], unlinked: ['dev-shared'] }
    },
    issues: [],
    entry: entryForm,
    subentries: 0
  });
  assert.equal(fetch.requests.length, 0);
});

test('a missing entry fails not_found for both preview and delete', async () => {
  const { run, ha, fetch } = await setup();
  ha.failures['config_entries/get_single'] = {
    code: 'not_found',
    message: 'Config entry not found'
  };
  await Promise.all(
    [
      ['integration', 'e-missing', '--delete', '--dry-run'],
      ['integration', 'e-missing', '--delete']
    ].map(async (args) => {
      const result = await run(...args);
      assert.equal(result.exitCode, 1, args.join(' '));
      assert.equal(result.stderr, 'not_found: integration "e-missing" does not exist\n');
    })
  );
  assert.equal(fetch.requests.length, 0);
});

test('a get_single unauthorized fails ha_error asking for an admin token, without posting', async () => {
  const { run, ha, fetch } = await setup();
  ha.failures['config_entries/get_single'] = { code: 'unauthorized', message: 'x' };
  const result = await run('integration', 'e-1', '--delete', '--dry-run');
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^ha_error: .*needs an admin token/);
  assert.equal(fetch.requests.length, 0);
});

test('delete removes the entry, verifies it is gone and reports requireRestart', async () => {
  const { run, ha, fetch } = await setup();
  let reads = 0;
  ha.onCommand = (command) => {
    if (command === 'config_entries/get_single' && ++reads === 2) {
      ha.failures['config_entries/get_single'] = { code: 'not_found', message: 'gone' };
    }
  };
  const result = await run('integration', 'e-1', '--delete');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    operation: 'delete',
    kind: 'integration',
    id: 'e-1',
    verified: true,
    requireRestart: false
  });
  assert.deepEqual(
    fetch.requests.map((request) => `${request.init?.method} ${request.url}`),
    [`DELETE https://ha.example${apiPath}/e-1`]
  );
});

test('a stale --if-hash fails conflict and deletes nothing', async () => {
  const { run, fetch } = await setup();
  const result = await run('integration', 'e-1', '--delete', '--if-hash', '0'.repeat(64));
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /conflict.*changed since the --if-hash hash/);
  assert.equal(fetch.requests.length, 0);
});

test('a refused delete of a working token is an admin error', async () => {
  const fetch = new FakeFetch();
  fetch.respond = ({ url, init }) => {
    if (url.endsWith('/api/config')) {
      return jsonResponse({ version: '2026.11.3', state: 'RUNNING', components: [] });
    }
    return jsonResponse({ message: 'unauthorized' }, init?.method === 'DELETE' ? 401 : 404);
  };
  const { run } = await setup(fetch);
  const result = await run('integration', 'e-1', '--delete');
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^ha_error: .*admin token/);
});

test('an unverifiable removal never claims verified', async () => {
  const { run, ha } = await setup();
  const present = await run('integration', 'e-1', '--delete');
  assert.equal(present.exitCode, 1);
  assert.match(present.stderr, /ha_error.*still exists/);
  let reads = 0;
  ha.onCommand = (command) => {
    if (command === 'config_entries/get_single' && ++reads === 2) {
      ha.failures['config_entries/get_single'] = { code: 'unknown_command', message: 'x' };
    }
  };
  const unreadable = await run('integration', 'e-1', '--delete');
  assert.equal(unreadable.exitCode, 1);
  assert.match(unreadable.stderr, /ha_error.*cannot verify/);
});

test('a transport failure on the delete reports an unknown outcome', async () => {
  const fetch = new FakeFetch();
  const { run } = await setup(fetch);
  const result = await run('integration', 'e-1', '--delete');
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /ha_error: .*outcome is unknown.*"loaded"/);
});
