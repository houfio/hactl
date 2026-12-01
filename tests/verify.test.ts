import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { FakeFetch, FakeKeychain, FakeSsh, hactl, jsonResponse, tempDir } from './helpers.ts';

const token = 'eyJhbGciOiJIUzI1NiJ9.verify-secret.c2ln';
const apiConfig = JSON.parse(
  await readFile(new URL('fixtures/api-config.json', import.meta.url), 'utf8')
) as { components: string[] };
const withoutHassio = {
  ...apiConfig,
  components: apiConfig.components.filter((c) => c !== 'hassio')
};

const contexts = [
  { name: 'home-a', url: 'https://a.example', install: 'haos', ssh: 'root@a.example' },
  { name: 'home-b', url: 'https://b.example', install: 'docker', ssh: 'lex@server' },
  { name: 'home-c', url: 'https://c.example', install: 'haos' }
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
  const run = (args: string[]) => hactl(['ctx', 'verify', ...args], { home, keychain, fetch, ssh });
  return { run, keychain, fetch, ssh };
}

function assertFails(result: { exitCode: number; stdout: string; stderr: string }, code: string) {
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, new RegExp(`^${code}: `));
  assert.match(result.stderr, /\nhint: /);
  assert.equal(result.stderr.includes(token), false);
}

test('without a name, verify checks the active context', async () => {
  const { run, fetch } = await setup({ active: 'home-c' });
  const result = await run([]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(fetch.requests[0]?.url, 'https://c.example/api/config');
});

test('with a name, verify checks that context and leaves the selection alone', async () => {
  const { run, fetch } = await setup({ active: 'home-a' });
  const result = await run(['home-c']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(fetch.requests[0]?.url, 'https://c.example/api/config');
});

test('a name together with --context fails with usage_error before any request', async () => {
  const { run, fetch, ssh } = await setup();
  assertFails(await run(['home-b', '--context', 'home-a']), 'usage_error');
  assert.equal(fetch.requests.length, 0);
  assert.equal(ssh.calls.length, 0);
});

test('a missing token fails with token_missing before any request or SSH call', async () => {
  const { run, keychain, fetch, ssh } = await setup();
  keychain.tokens.delete('home-b');
  assertFails(await run(['home-b']), 'token_missing');
  assert.equal(fetch.requests.length, 0);
  assert.equal(ssh.calls.length, 0);
});

test('a rejected token fails with unauthorized and makes no SSH call', async () => {
  const { run, fetch, ssh } = await setup();
  fetch.respond = () => new Response('', { status: 401 });
  const result = await run(['home-b']);
  assertFails(result, 'unauthorized');
  assert.match(result.stderr, /hactl ctx token-set home-b/);
  assert.equal(ssh.calls.length, 0);
});

test('a docker context on a HAOS host fails with install_mismatch suggesting haos', async () => {
  const { run, ssh } = await setup({ config: apiConfig });
  const result = await run(['home-b']);
  assertFails(result, 'install_mismatch');
  assert.match(result.stderr, /hactl ctx set home-b --install haos/);
  assert.equal(ssh.calls.length, 0);
});

test('a haos context without a Supervisor fails with install_mismatch suggesting docker', async () => {
  const { run } = await setup({ config: withoutHassio });
  const result = await run(['home-a']);
  assertFails(result, 'install_mismatch');
  assert.match(result.stderr, /hactl ctx set home-a --install docker/);
});

test('a context without ssh makes no SSH call', async () => {
  const { run, ssh } = await setup();
  const result = await run(['home-c']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(ssh.calls.length, 0);
});

test('a stopped container fails with container_not_running naming the container and target', async () => {
  const { run, ssh } = await setup();
  ssh.respond = (command) => (command.startsWith('docker inspect') ? { stdout: 'false\n' } : {});
  const result = await run(['home-b']);
  assertFails(result, 'container_not_running');
  assert.match(result.stderr, /"homeassistant".*lex@server/);
});

test('an SSH user that cannot run docker fails with container_not_running', async () => {
  const { run, ssh } = await setup();
  ssh.respond = () => ({
    code: 1,
    stderr: 'permission denied while trying to connect to the Docker daemon socket'
  });
  const result = await run(['home-b']);
  assertFails(result, 'container_not_running');
  assert.match(result.stderr, /permission denied/);
});

test('a wrong config folder fails with config_dir_missing naming the folder', async () => {
  const { run, ssh } = await setup();
  ssh.respond = (command) => (command.startsWith('test -r') ? { code: 1 } : {});
  const result = await run(['home-a']);
  assertFails(result, 'config_dir_missing');
  assert.match(result.stderr, /\/config/);
  assert.match(result.stderr, /hactl ctx set home-a --config-dir <path>/);
});

test('an SSH login failure fails with ssh_failed', async () => {
  const { run, ssh } = await setup();
  ssh.respond = () => ({ code: 255, stderr: 'root@a.example: Permission denied (publickey).' });
  assertFails(await run(['home-a']), 'ssh_failed');
});

test('docker checks run in order with quoted arguments', async () => {
  const { run, ssh } = await setup();
  assert.equal((await run(['home-b'])).exitCode, 0);
  assert.deepEqual(ssh.calls, [
    { target: 'lex@server', command: "docker inspect -f '{{.State.Running}}' 'homeassistant'" },
    { target: 'lex@server', command: "test -r '/opt/homeassistant/config/.HA_VERSION'" }
  ]);
});

test('haos output has the verified fields and no token', async () => {
  const { run } = await setup();
  const result = await run(['home-a']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    context: 'home-a',
    url: 'https://a.example',
    install: 'haos',
    version: '2026.11.3',
    state: 'RUNNING',
    ssh: 'root@a.example',
    configDir: '/config'
  });
  assert.equal(result.stdout.includes(token), false);
});

test('docker output includes the container', async () => {
  const { run } = await setup();
  const result = await run(['home-b']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    context: 'home-b',
    url: 'https://b.example',
    install: 'docker',
    version: '2026.11.3',
    state: 'RUNNING',
    ssh: 'lex@server',
    configDir: '/opt/homeassistant/config',
    container: 'homeassistant'
  });
});

test('HTTP-only output leaves out ssh, configDir and container', async () => {
  const { run } = await setup();
  const result = await run(['home-c']);
  assert.deepEqual(result.json(), {
    context: 'home-c',
    url: 'https://c.example',
    install: 'haos',
    version: '2026.11.3',
    state: 'RUNNING'
  });
});
