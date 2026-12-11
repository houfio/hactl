import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ContextDefinition } from '../src/contexts.ts';
import { tarBytes } from '../src/tar.ts';
import {
  FakeFetch,
  FakeHa,
  FakeKeychain,
  FakeSsh,
  hactl,
  haFixtures,
  jsonResponse,
  tempDir
} from './helpers.ts';

const token = 'lit.eral-token';

async function setup(context?: Partial<ContextDefinition>) {
  const home = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, 'contexts.json'),
    JSON.stringify({
      contexts: [{ name: 'home', url: 'https://ha.example', install: { type: 'haos' }, ...context }]
    })
  );
  await writeFile(join(folder, 'config.json'), JSON.stringify({ context: 'home' }));
  const keychain = new FakeKeychain();
  keychain.tokens.set('home', token);
  const ha = new FakeHa();
  ha.token = token;
  return { home, keychain, ha };
}

test('the active token inside a printed JSON value shows as REDACTED', async () => {
  const { ha, ...options } = await setup();
  ha.events = [{ result: { note: `took ${token} here` } }];
  const result = await hactl(['template', '{{ x }}'], { ...options, ha });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /took REDACTED here/);
  assert.doesNotMatch(result.stdout, /lit\.eral-token/);
});

test('the active token inside a streamed log line shows as REDACTED', async () => {
  const { ha, ...options } = await setup();
  ha.logs = [`first ${token}`, 'plain'];
  const result = await hactl(['logs'], { ...options, ha });
  assert.equal(result.stdout, 'first REDACTED\nplain\n');
});

test('the active token inside an error message shows as REDACTED', async () => {
  const { ha, ...options } = await setup();
  ha.failures['render_template'] = `refused by ${token}`;
  const result = await hactl(['template', '{{ x }}'], { ...options, ha });
  assert.equal(result.stderr, 'ha_error: render_template failed: refused by REDACTED\n');
});

test('a written snapshot file holds REDACTED where the active token appears', async () => {
  const { home, ha, ...options } = await setup();
  ha.results = await haFixtures();
  const states = ha.results['get_states'] as { entity_id: string; state: string }[];
  states[0]!.state = `uses ${token}`;
  const result = await hactl(['snapshot', '--out', 'snap.json'], { ...options, home, ha });
  assert.equal(result.exitCode, 0, result.stderr);
  const raw = await readFile(join(home, 'snap.json'), 'utf8');
  assert.match(raw, /uses REDACTED/);
  assert.doesNotMatch(raw, /lit\.eral-token/);
});

test('an adopted component file holds REDACTED where the active token appears', async () => {
  const { home, keychain, ha } = await setup({ install: { type: 'haos' }, ssh: 'lex@host' });
  const content = `token is ${token}`;
  const digest = createHash('sha256').update(content).digest('hex');
  const ssh = new FakeSsh();
  ssh.respond = () => ({
    code: 0,
    stdout: `root /config\n${digest} ${Buffer.byteLength(content)} a.py\n`
  });
  ssh.respondBytes = () => ({
    code: 0,
    stdout: tarBytes([{ path: 'a.py', bytes: Buffer.from(content) }])
  });
  const cwd = await tempDir();
  await mkdir(join(cwd, 'custom_components', 'my_int'), { recursive: true });
  await writeFile(
    join(cwd, 'hactl-sync.json'),
    JSON.stringify({
      version: 2,
      resources: [{ kind: 'custom-component', id: 'my_int', dir: 'custom_components/my_int' }]
    })
  );
  const env = { XDG_STATE_HOME: await tempDir() };
  const fetch = new FakeFetch();
  fetch.respond = ({ url: location }) =>
    location.endsWith('/api/config')
      ? jsonResponse({ version: '2026.12.0', state: 'RUNNING', components: [] })
      : jsonResponse({ message: 'not found' }, 404);
  const run = (args: readonly string[]) =>
    hactl(['sync', ...args], { home, cwd, keychain, ssh, env, ha, fetch });
  assert.equal((await run(['enroll', 'home', 'https://ha.example'])).stderr, '');
  const result = await run(['adopt', 'custom-component', 'my_int', '--overwrite']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(
    await readFile(join(cwd, 'custom_components', 'my_int', 'a.py'), 'utf8'),
    'token is REDACTED'
  );
});

test('an adopted sync body file holds REDACTED where the active token appears', async () => {
  const { home, keychain, ha } = await setup();
  ha.results = await haFixtures();
  const cwd = await tempDir();
  const state = await tempDir();
  await writeFile(join(cwd, 'hactl-sync.json'), JSON.stringify({ version: 2, resources: [] }));
  const configs = new Map<string, unknown>([
    ['script:x', { alias: `uses ${token}`, sequence: [] }]
  ]);
  const fetch = new FakeFetch();
  fetch.respond = ({ url: location }) => {
    if (location.endsWith('/api/config')) {
      return jsonResponse({ version: '2026.12.0', state: 'RUNNING', components: [] });
    }
    const [, kind, id] = /\/api\/config\/(\w+)\/config\/(.+)$/.exec(location)!;
    const key = `${kind}:${id}`;
    return configs.has(key)
      ? jsonResponse(configs.get(key))
      : jsonResponse({ message: 'Resource not found' }, 404);
  };
  const env = { XDG_STATE_HOME: state };
  const run = (args: readonly string[]) =>
    hactl(['sync', ...args], { home, cwd, keychain, ha, fetch, env });
  assert.equal((await run(['enroll', 'home', 'https://ha.example'])).stderr, '');
  const adopt = await run(['adopt', 'script', 'x']);
  assert.equal(adopt.exitCode, 0, adopt.stderr);
  const raw = await readFile(join(cwd, 'script-x.json'), 'utf8');
  assert.match(raw, /uses REDACTED/);
  assert.doesNotMatch(raw, /lit\.eral-token/);
});
