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

test('a pulled component file holds REDACTED where the active token appears', async () => {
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
  const fetch = new FakeFetch();
  const result = await hactl(['sync', 'pull', 'component', 'my_int'], {
    home,
    cwd,
    keychain,
    ssh,
    ha,
    fetch
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(
    await readFile(join(cwd, 'custom_components', 'my_int', 'a.py'), 'utf8'),
    'token is REDACTED'
  );
});

test('a pulled sync file holds REDACTED where the active token appears', async () => {
  const { home, keychain, ha } = await setup();
  const cwd = await tempDir();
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
  const result = await hactl(['sync', 'pull', 'script', 'x'], { home, cwd, keychain, ha, fetch });
  assert.equal(result.exitCode, 0, result.stderr);
  const raw = await readFile(join(cwd, 'scripts', 'x.yaml'), 'utf8');
  assert.match(raw, /uses REDACTED/);
  assert.doesNotMatch(raw, /lit\.eral-token/);
});
