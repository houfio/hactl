import assert from 'node:assert/strict';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { FakeKeychain, hactl, tempDir, setup } from './helpers.ts';

const token = 'eyJhbGciOiJIUzI1NiJ9.e2e-token.c2lnbmF0dXJl';

async function filesUnder(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true, recursive: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

test('full flow: set, login, list, project override, view, use, delete', async () => {
  const home = await tempDir();
  const xdg = await tempDir();
  const proj = await tempDir();
  const keychain = new FakeKeychain();
  const { ha, fetch } = await setup();
  ha.token = token;
  const env = { XDG_CONFIG_HOME: xdg };
  const run = async (args: string[], options: { cwd?: string; tokenInput?: string } = {}) => {
    const result = await hactl(args, { home, env, keychain, ha, fetch, ...options });
    assert.equal(result.exitCode, 0, `${args.join(' ')}: ${result.stderr}`);
    return result;
  };

  await run(['context', 'set', 'home-a', '--mode', 'read-only', '--url', 'https://a.example']);
  await run([
    'context',
    'set',
    'home-b',
    '--mode',
    'read-only',
    '--url',
    'https://b.example',
    '--install',
    'docker',
    '--container',
    'homeassistant',
    '--ssh',
    'lex@server'
  ]);
  await run(['context', 'login', 'home-b', '--token'], { tokenInput: `${token}\n` });

  type Entry = { name: string; token: string; active?: unknown };
  const list = async (cwd?: string) =>
    (await run(['context', 'list'], cwd === undefined ? {} : { cwd })).json() as Entry[];
  assert.deepEqual(
    (await list()).filter((c) => c.active !== undefined).map((c) => c.name),
    ['home-a']
  );

  await writeFile(join(proj, '.hactl.json'), JSON.stringify({ context: 'home-b' }));
  const inProject = (await list(proj)).find((c) => c.name === 'home-b');
  assert.deepEqual(inProject?.active, { source: 'project', path: join(proj, '.hactl.json') });
  assert.equal(inProject?.token, 'set');

  const use = await run(['context', 'use', 'home-a'], { cwd: proj });
  assert.match(use.stderr, /stays active here/);

  await run(['context', 'delete', 'home-b']);
  assert.equal(keychain.tokens.has('home-b'), false);

  // Everything lives under XDG_CONFIG_HOME, never under ~/.config.
  assert.deepEqual(await filesUnder(home), []);
});
