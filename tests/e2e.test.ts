import assert from 'node:assert/strict';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { FakeKeychain, hactl, tempDir, type RunResult } from './helpers.ts';

const token = 'eyJhbGciOiJIUzI1NiJ9.e2e-secret.c2lnbmF0dXJl';

async function filesUnder(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true, recursive: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

test('full flow: set, token-set, list, project override, view, use, delete; the token never leaks', async () => {
  const home = await tempDir();
  const xdg = await tempDir();
  const proj = await tempDir();
  const keychain = new FakeKeychain();
  const env = { XDG_CONFIG_HOME: xdg };
  const results: RunResult[] = [];
  const run = async (args: string[], options: { cwd?: string; tokenInput?: string } = {}) => {
    const result = await hactl(args, { home, env, keychain, ...options });
    results.push(result);
    assert.equal(result.exitCode, 0, `${args.join(' ')}: ${result.stderr}`);
    return result;
  };

  await run(['ctx', 'set', 'home-a', '--url', 'https://a.example', '--install', 'haos']);
  await run([
    'ctx',
    'set',
    'home-b',
    '--url',
    'https://b.example',
    '--install',
    'docker',
    '--ssh',
    'lex@server'
  ]);
  await run(['ctx', 'token-set', 'home-b'], { tokenInput: `${token}\n` });
  await run(['ctx', 'use', 'home-a']);

  const listed = (await run(['ctx', 'list'])).json() as { name: string; active: boolean }[];
  assert.deepEqual(
    listed.filter((c) => c.active).map((c) => c.name),
    ['home-a']
  );

  await writeFile(join(proj, '.hactl.json'), JSON.stringify({ context: 'home-b' }));
  assert.deepEqual((await run(['config', 'view'], { cwd: proj })).json(), {
    context: { value: 'home-b', source: 'project', path: join(proj, '.hactl.json') }
  });
  assert.equal(
    ((await run(['ctx', 'describe', 'home-b'])).json() as { token: string }).token,
    'set'
  );

  const use = await run(['ctx', 'use', 'home-a'], { cwd: proj });
  assert.match(use.stderr, /stays active here/);

  await run(['ctx', 'delete', 'home-b']);
  assert.equal(keychain.tokens.has('home-b'), false);

  // Everything lives under XDG_CONFIG_HOME, never under ~/.config.
  assert.deepEqual(await filesUnder(home), []);

  for (const result of results) {
    assert.equal(result.stdout.includes(token), false);
    assert.equal(result.stderr.includes(token), false);
  }
  const files = [...(await filesUnder(xdg)), ...(await filesUnder(proj))];
  const contents = await Promise.all(files.map((file) => readFile(file, 'utf8')));
  assert.ok(files.length > 0);
  contents.forEach((content, index) => assert.equal(content.includes(token), false, files[index]));
});
