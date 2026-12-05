import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  FakeFetch,
  FakeHa,
  FakeKeychain,
  FakeSsh,
  hactl,
  jsonResponse,
  tempDir
} from './helpers.ts';

const token = 'synthetic-verify-credential';
const apiConfig = JSON.parse(
  await readFile(new URL('fixtures/api-config.json', import.meta.url), 'utf8')
) as { components: string[] };
const withoutHassio = {
  ...apiConfig,
  components: apiConfig.components.filter((c) => c !== 'hassio')
};

const contexts = [
  { name: 'home-a', url: 'https://a.example', install: { type: 'haos' }, ssh: 'root@a.example' },
  {
    name: 'home-b',
    url: 'https://b.example',
    install: { type: 'docker', container: 'ha' },
    ssh: 'lex@server'
  },
  { name: 'home-c', url: 'https://c.example', install: { type: 'haos' } }
];

async function setup(options: { active?: string; config?: unknown } = {}) {
  const home = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'contexts.json'), JSON.stringify({ contexts }));
  if (options.active !== undefined) {
    await writeFile(join(folder, 'config.json'), JSON.stringify({ context: options.active }));
  }
  const keychain = new FakeKeychain();
  for (const context of contexts) {
    keychain.tokens.set(context.name, token);
  }
  const fetch = new FakeFetch();
  fetch.respond = ({ url }) =>
    jsonResponse(options.config ?? (url.startsWith('https://b.') ? withoutHassio : apiConfig));
  const ssh = new FakeSsh();
  ssh.respond = (command) => (command.startsWith('docker inspect') ? { stdout: 'true\n' } : {});
  const ha = new FakeHa();
  ha.token = token;
  /** Runs verify, first selecting `name` when given. */
  const run = async (name?: string, args: string[] = []) => {
    if (name !== undefined) {
      await writeFile(join(folder, 'config.json'), JSON.stringify({ context: name }));
    }
    return hactl(['ctx', 'verify', ...args], { home, keychain, fetch, ssh, ha });
  };
  return { home, run, keychain, fetch, ssh, ha };
}

function assertFails(result: { exitCode: number; stdout: string; stderr: string }, code: string) {
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, new RegExp(`^${code}: `));
  assert.equal(result.stderr.includes(token), false);
}

test('verify checks the active context', async () => {
  const { run, fetch } = await setup({ active: 'home-c' });
  const result = await run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(fetch.requests[0]?.url, 'https://c.example/api/config');
});

test('verify prints the check results, never HA state or the token', async () => {
  const { run } = await setup({
    config: { ...apiConfig, version: `version ${token}`, state: token }
  });
  const result = await run('home-c');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { http: true, websocket: true });
  assert.equal(result.stdout.includes(token), false);
});

test('verify redacts the active token in an HTTP connection failure', async () => {
  const { run, fetch } = await setup();
  fetch.respond = () => {
    throw new TypeError('fetch failed', { cause: new Error(`connection refused: ${token}`) });
  };
  const result = await run('home-c');
  assert.match(result.stderr, /^unreachable: .*connection refused: REDACTED/);
});

test('verify redacts the active token in SSH login failures', async () => {
  const { run, ssh } = await setup();
  ssh.respond = () => ({ code: 255, stderr: `login refused: ${token}` });
  assert.match((await run('home-a')).stderr, /^ssh_failed: .*login refused: REDACTED/);
});

test('verify redacts the active token in Docker inspection failures', async () => {
  const { run, ssh } = await setup();
  ssh.respond = () => ({ code: 1, stderr: `inspect failed: ${token}` });
  assert.match((await run('home-b')).stderr, /^container_not_running: .*inspect failed: REDACTED/);
});

test('verify takes no context name', async () => {
  const { run, fetch } = await setup({ active: 'home-a' });
  assertFails(await run(undefined, ['home-c']), 'usage_error');
  assert.equal(fetch.requests.length, 0);
});

test('a missing token fails with token_missing before any request or SSH call', async () => {
  const { run, keychain, fetch, ssh } = await setup();
  keychain.tokens.delete('home-b');
  assertFails(await run('home-b'), 'token_missing');
  assert.equal(fetch.requests.length, 0);
  assert.equal(ssh.calls.length, 0);
});

test('a rejected token fails with unauthorized and makes no SSH call', async () => {
  const { run, fetch, ssh } = await setup();
  fetch.respond = () => new Response('', { status: 401 });
  const result = await run('home-b');
  assertFails(result, 'unauthorized');
  assert.match(result.stderr, /hactl ctx token-set home-b/);
  assert.equal(ssh.calls.length, 0);
});

test('verify uses HACTL_TOKEN for the context HACTL_CONTEXT names and never prints it', async () => {
  const { home, keychain, fetch, ssh, ha } = await setup();
  ha.token = 'env-secret-token';
  const result = await hactl(['ctx', 'verify'], {
    home,
    keychain,
    fetch,
    ssh,
    ha,
    env: { HACTL_CONTEXT: 'home-c', HACTL_TOKEN: 'env-secret-token' }
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(fetch.requests[0]?.init?.headers, {
    Authorization: 'Bearer env-secret-token'
  });
  assert.equal(result.stdout.includes('env-secret-token'), false);
  assert.equal(result.stderr.includes('env-secret-token'), false);
});

test('a docker context on a HAOS host fails with install_mismatch suggesting haos', async () => {
  const { run, ssh } = await setup({ config: apiConfig });
  const result = await run('home-b');
  assertFails(result, 'install_mismatch');
  assert.match(result.stderr, /hactl ctx set home-b --install haos/);
  assert.equal(ssh.calls.length, 0);
});

test('a haos context without a Supervisor fails with install_mismatch suggesting docker', async () => {
  const { run } = await setup({ config: withoutHassio });
  const result = await run('home-a');
  assertFails(result, 'install_mismatch');
  assert.match(result.stderr, /hactl ctx set home-a --install docker --container <name>/);
});

test('a context without ssh makes no SSH call', async () => {
  const { run, ssh } = await setup();
  const result = await run('home-c');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(ssh.calls.length, 0);
});

test('a stopped container fails with container_not_running naming the container and target', async () => {
  const { run, ssh } = await setup();
  ssh.respond = (command) => (command.startsWith('docker inspect') ? { stdout: 'false\n' } : {});
  const result = await run('home-b');
  assertFails(result, 'container_not_running');
  assert.match(result.stderr, /"ha".*lex@server/);
});

test('an SSH user that cannot run docker fails with container_not_running', async () => {
  const { run, ssh } = await setup();
  ssh.respond = () => ({
    code: 1,
    stderr: 'permission denied while trying to connect to the Docker daemon socket'
  });
  const result = await run('home-b');
  assertFails(result, 'container_not_running');
  assert.match(result.stderr, /permission denied/);
});

test('a haos SSH add-on without /config fails with config_dir_missing naming /config', async () => {
  const { run, ssh } = await setup();
  ssh.respond = (command) => (command.startsWith('test -r') ? { code: 1 } : {});
  const result = await run('home-a');
  assertFails(result, 'config_dir_missing');
  assert.match(result.stderr, /\/config\/.HA_VERSION/);
  assert.match(result.stderr, /SSH app \(add-on\) that exposes `\/config`/);
});

test('a container without /config fails with config_dir_missing suggesting --container', async () => {
  const { run, ssh } = await setup();
  ssh.respond = (command) =>
    command.startsWith('docker inspect') ? { stdout: 'true\n' } : { code: 1 };
  const result = await run('home-b');
  assertFails(result, 'config_dir_missing');
  assert.match(result.stderr, /Check that \/config is readable/);
  assert.match(result.stderr, /hactl ctx set home-b --container <name>/);
});

test('an SSH login failure fails with ssh_failed', async () => {
  const { run, ssh } = await setup();
  ssh.respond = () => ({ code: 255, stderr: 'root@a.example: Permission denied (publickey).' });
  assertFails(await run('home-a'), 'ssh_failed');
});

test('haos checks /config directly over SSH', async () => {
  const { run, ssh } = await setup();
  assert.equal((await run('home-a')).exitCode, 0);
  assert.deepEqual(ssh.calls, [
    { target: 'root@a.example', command: 'test -r /config/.HA_VERSION' }
  ]);
});

test('docker checks the container, then /config inside it, with quoted arguments', async () => {
  const { run, ssh } = await setup();
  assert.equal((await run('home-b')).exitCode, 0);
  assert.deepEqual(ssh.calls, [
    { target: 'lex@server', command: "docker inspect -f '{{.State.Running}}' 'ha'" },
    { target: 'lex@server', command: "docker exec 'ha' test -r /config/.HA_VERSION" }
  ]);
});

test('verify checks WebSocket auth after HTTP and before SSH, and closes it', async () => {
  const { run, ha, ssh } = await setup();
  const result = await run('home-a');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { http: true, websocket: true, ssh: true });
  assert.deepEqual(ha.urls, ['wss://a.example/api/websocket']);
  assert.equal(ha.closes, 1);
  assert.equal(ssh.calls.length, 1);
});

test('an unreachable WebSocket fails before any SSH call', async () => {
  const { run, ha, ssh } = await setup();
  ha.mode = 'refuse';
  const result = await run('home-a');
  assertFails(result, 'unreachable');
  assert.equal(ssh.calls.length, 0);
});

test('a token refused over WebSocket fails with unauthorized before SSH', async () => {
  const { run, ha, ssh } = await setup();
  ha.token = 'some-other-token';
  const result = await run('home-a');
  assertFails(result, 'unauthorized');
  assert.equal(ssh.calls.length, 0);
});

for (const name of ['home-a', 'home-c']) {
  test(`${name}: output is the check results, without the token`, async () => {
    const { run } = await setup();
    const result = await run(name);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.json(), {
      http: true,
      websocket: true,
      ...(name === 'home-a' ? { ssh: true } : {})
    });
    assert.equal(result.stdout.includes(token), false);
  });
}
