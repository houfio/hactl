import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { tokenScrubbedOutput } from '../../src/cli/context.ts';
import { tarBytes } from '../../src/ha/tar.ts';
import type { ContextDefinition } from '../../src/local/contexts.ts';
import { decodeCredential, encodeCredential } from '../../src/local/credential.ts';
import { Secret, scrubText, scrubBytes } from '../../src/local/secret.ts';
import { tempDir } from '../temp-dir.ts';
import { FakeHa, jsonResponse } from './fake-ha.ts';
import { FakeFetch, FakeKeychain, FakeSsh, hactl } from './helpers.ts';

const token = 'lit.eral-token';

test('output and exports scrub the entire session, not just the bearer', () => {
  const raw = encodeCredential({
    type: 'oauth',
    url: 'https://example.org',
    clientId: 'http://127.0.0.1:1234/hactl',
    token: new Secret(token),
    refresh: new Secret('refresh-secret'),
    expiresAt: 1000
  });
  const current = decodeCredential(raw).token;
  const text = `${token} refresh-secret ${raw.reveal()} public`;
  const expected = 'REDACTED REDACTED REDACTED public';
  assert.equal(scrubText(text, current), expected);
  assert.equal(scrubBytes(Buffer.from(text), current).toString(), expected);
  let out = '';
  const stream = { write: (s: string) => (out += s) };
  const proc = tokenScrubbedOutput({ stdout: stream, stderr: stream });
  proc.scrubToken(new Secret('callback-code'));
  proc.scrubToken(current);
  proc.stderr.write(`callback-code ${text}`);
  assert.equal(out, `REDACTED ${expected}`);
});

async function setup(context?: Partial<ContextDefinition>) {
  const home = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, 'contexts.json'),
    JSON.stringify({
      contexts: [{ name: 'home', mode: 'read-only', url: 'https://ha.example', ...context }]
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

test('a pulled component file holds REDACTED where the active token appears', async () => {
  const { home, keychain, ha } = await setup({ ssh: { target: 'lex@host', install: 'haos' } });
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
