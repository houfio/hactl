import assert from 'node:assert/strict';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { tempDir } from '../temp-dir.ts';
import { jsonResponse } from './fake-ha.ts';
import { setup } from './helpers.ts';

test('the selected profile blocks writes before keychain access or token resolution', async () => {
  const { run, keychain, ha } = await setup({
    contexts: [
      { name: 'home', url: 'https://ha.example', mode: 'read-write' },
      { name: 'inspect', url: 'https://ha.example', mode: 'read-only' }
    ]
  });
  const cwd = await tempDir();
  await writeFile(join(cwd, '.hactl.json'), '{"context":"inspect"}');
  let lookups = 0;
  keychain.get = async () => {
    lookups++;
    throw new Error('keychain unavailable');
  };
  const project = await run(['restart'], undefined, { cwd });
  const env = await run(['restart'], undefined, {
    env: { HACTL_CONTEXT: 'inspect', HACTL_TOKEN: ha.token }
  });
  for (const result of [project, env]) {
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^read_only: .*"inspect".*\nhint: .*hactl context list/);
  }
  assert.equal(lookups, 0);
  assert.deepEqual(ha.urls, []);
});

test('global read-only selection refuses even a response-only service without a token', async () => {
  const { run, keychain, fetch } = await setup({ mode: 'read-only' });
  keychain.tokens.clear();
  const result = await run(['call', 'weather.get_forecasts', '--response']);
  assert.match(result.stderr, /^read_only: .*"home"/);
  assert.deepEqual(fetch.requests, []);
  assert.match((await run(['overview'])).stderr, /^token_missing:/);
  assert.match((await run(['--errors'])).stdout, /read_only.*context list/s);
});

for (const [args, input] of [
  [['call', 'light.turn_on']],
  [['restart']],
  [['apply', 'script', 'example', '--file', '-'], 'alias: Example\nsequence: []'],
  [['delete', 'script', 'example']],
  [['init', 'packages']],
  [['flow', 'start', 'threshold']],
  [['flow', 'options', 'entry1']],
  [['flow', 'show', 'config:abc']],
  [['flow', 'submit', 'config:abc', '--file', '-'], '{}'],
  [['flow', 'abort', 'options:abc']]
] as const) {
  test(`read-only prevents remote traffic for ${args.join(' ')}`, async () => {
    const { run, ha, fetch, ssh } = await setup({
      mode: 'read-only',
      ssh: { target: 'host', install: 'haos' }
    });
    const result = await run(args, input);
    assert.match(result.stderr, /^read_only:/);
    assert.deepEqual(ha.urls, []);
    assert.deepEqual(fetch.requests, []);
    assert.deepEqual(ssh.calls, []);
  });
}

test('read-only permits local sync and previews, but not a forced push', async () => {
  const { run, store, ha, fetch, ssh } = await setup({ mode: 'read-only' });
  const cwd = await tempDir();
  const lock = join(cwd, 'hactl-lock.json');
  const sync = (...args: string[]) => run(['sync', ...args], undefined, { cwd });
  store.configs.set('script:evening', { alias: 'Evening', sequence: [] });
  const pull = await sync('pull', 'script', 'evening');
  assert.equal(pull.exitCode, 0, pull.stderr);
  const before = await readFile(lock, 'utf8');
  await writeFile(join(cwd, 'scripts', 'evening.yaml'), 'alias: Updated\nsequence: []\n');
  const preview = await sync('push', '--dry-run');
  assert.equal(preview.exitCode, 0, preview.stderr);
  assert.match(preview.stdout, /Updated/);
  const connections = ha.urls.length;
  const requests = fetch.requests.length;
  const push = await sync('push', '--force');
  assert.match(push.stderr, /^read_only:/);
  assert.equal(ha.urls.length, connections);
  assert.equal(fetch.requests.length, requests);
  assert.deepEqual(ssh.calls, []);
  assert.equal(await readFile(lock, 'utf8'), before);
  await assert.rejects(stat(join(cwd, '.hactl-sync.guard')), { code: 'ENOENT' });
  const forget = await sync('forget', 'script', 'evening', '--force');
  assert.equal(forget.exitCode, 0, forget.stderr);
  assert.deepEqual(store.configs.get('script:evening'), { alias: 'Evening', sequence: [] });
});

test('read-only permits previews, including calls, and flow discovery', async () => {
  const { run, store, fetch, ha } = await setup({ mode: 'read-only' });
  store.configs.set('script:evening', { alias: 'Evening', sequence: [] });
  const apply = await run(
    ['apply', 'script', 'evening', '--file', '-', '--dry-run'],
    'alias: New\nsequence: []'
  );
  assert.equal(apply.exitCode, 0, apply.stderr);
  const deletion = await run(['delete', 'script', 'evening', '--dry-run']);
  assert.equal(deletion.exitCode, 0, deletion.stderr);
  assert.equal(store.configs.get('script:evening')?.['alias'], 'Evening');
  ha.results['get_services'] = { light: { turn_on: {} } };
  const call = await run(['call', 'light.turn_on', '--dry-run']);
  assert.equal(call.exitCode, 0, call.stderr);
  fetch.respond = () => jsonResponse(['threshold']);
  const discovery = await run(['flow', 'available']);
  assert.equal(discovery.exitCode, 0, discovery.stderr);
  assert.match(discovery.stdout, /threshold/);
});
