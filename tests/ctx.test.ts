import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { FakeKeychain, hactl, tempDir } from './helpers.ts';

const folderOf = (home: string) => join(home, '.config', 'hactl');
const readJson = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, 'utf8'));

/** A home whose contexts.json defines `names` as haos contexts at https://<name>.example. */
async function withContexts(...names: string[]) {
  const home = await tempDir();
  await mkdir(folderOf(home), { recursive: true });
  const contexts = names.map((name) => ({ name, url: `https://${name}.example`, install: 'haos' }));
  await writeFile(join(folderOf(home), 'contexts.json'), JSON.stringify({ contexts }));
  return { home, keychain: new FakeKeychain() };
}

test('ctx set creates a context and does not switch to it', async () => {
  const home = await tempDir();
  const result = await hactl(
    [
      'ctx',
      'set',
      'home-b',
      '--url',
      'https://ha.example.ts.net',
      '--install',
      'docker',
      '--ssh',
      'lex@server'
    ],
    { home }
  );
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readJson(join(folderOf(home), 'contexts.json')), {
    contexts: [
      { name: 'home-b', url: 'https://ha.example.ts.net', install: 'docker', ssh: 'lex@server' }
    ]
  });
  assert.deepEqual((await hactl(['config', 'view'], { home })).json(), {
    context: { value: null, source: 'default' }
  });
  assert.match(result.stderr, /hactl ctx token-set home-b/);
});

test('ctx set saves a docker context without ssh', async () => {
  const home = await tempDir();
  const result = await hactl(
    ['ctx', 'set', 'home-c', '--url', 'https://ha.example.ts.net', '--install', 'docker'],
    { home }
  );
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readJson(join(folderOf(home), 'contexts.json')), {
    contexts: [{ name: 'home-c', url: 'https://ha.example.ts.net', install: 'docker' }]
  });
  assert.equal('ssh' in (result.json() as object), false);
});

test('ctx set accepts --config-dir in kebab case', async () => {
  const home = await tempDir();
  const result = await hactl(
    ['ctx', 'set', 'a', '--url', 'https://a.example', '--install', 'haos', '--config-dir', '/cfg'],
    { home }
  );
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((result.json() as { configDir: string }).configDir, '/cfg');
});

test('ctx set updates only the given fields', async () => {
  const home = await tempDir();
  await hactl(
    [
      'ctx',
      'set',
      'home-b',
      '--url',
      'https://x.example',
      '--install',
      'docker',
      '--ssh',
      'lex@server'
    ],
    { home }
  );
  const result = await hactl(['ctx', 'set', 'home-b', '--ssh', 'lex@other'], { home });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readJson(join(folderOf(home), 'contexts.json')), {
    contexts: [{ name: 'home-b', url: 'https://x.example', install: 'docker', ssh: 'lex@other' }]
  });
});

for (const [label, args, pattern] of [
  [
    'an invalid name',
    ['ctx', 'set', 'Home_B', '--url', 'https://x', '--install', 'haos'],
    /invalid context name/
  ],
  ['--install missing on create', ['ctx', 'set', 'new-one', '--url', 'https://x'], /--install/],
  [
    '--container on haos',
    ['ctx', 'set', 'h', '--url', 'https://x', '--install', 'haos', '--container', 'c'],
    /--container only applies to docker/
  ],
  ['an invalid url', ['ctx', 'set', 'h', '--url', 'nope', '--install', 'haos'], /url/]
] as const) {
  test(`ctx set fails with usage_error for ${label}, writing nothing`, async () => {
    const home = await tempDir();
    const result = await hactl(args, { home });
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^usage_error: /);
    assert.match(result.stderr, pattern);
    await assert.rejects(readFile(join(folderOf(home), 'contexts.json')), /ENOENT/);
  });
}

test('ctx alone prints its help, listing the subcommands', async () => {
  const result = await hactl(['ctx'], { home: await tempDir() });
  assert.equal(result.exitCode, 0, result.stderr);
  for (const subcommand of ['list', 'use', 'current', 'describe', 'set', 'delete', 'token-set']) {
    assert.match(result.stdout, new RegExp(`\\b${subcommand}\\b`));
  }
});

test('ctx list lists all contexts and marks the active one', async () => {
  const { home, keychain } = await withContexts('home-a', 'home-b');
  await hactl(['ctx', 'use', 'home-b'], { home, keychain });
  const result = await hactl(['ctx', 'list'], { home, keychain });
  assert.equal(result.exitCode, 0, result.stderr);
  const listed = result.json() as { name: string; active: boolean }[];
  assert.deepEqual(
    listed.map(({ name, active }) => ({ name, active })),
    [
      { name: 'home-a', active: false },
      { name: 'home-b', active: true }
    ]
  );
});

test('ctx list with no contexts file prints an empty list', async () => {
  const result = await hactl(['ctx', 'list'], { home: await tempDir() });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.json(), []);
});

test('bare `ctx <name>` fails with usage_error and switches nothing', async () => {
  const { home, keychain } = await withContexts('home-a');
  const result = await hactl(['ctx', 'home-a'], { home, keychain });
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^usage_error: /);
  await assert.rejects(readFile(join(folderOf(home), 'config.json')), /ENOENT/);
});

test('ctx describe shows resolved fields and the token state, never the token', async () => {
  const { home, keychain } = await withContexts('home-b');
  const missing = await hactl(['ctx', 'describe', 'home-b'], { home, keychain });
  assert.deepEqual(missing.json(), {
    name: 'home-b',
    url: 'https://home-b.example',
    install: 'haos',
    configDir: '/config',
    token: 'missing'
  });
  keychain.tokens.set('home-b', 's3cr3t.token');
  const set = await hactl(['ctx', 'describe', 'home-b'], { home, keychain });
  assert.equal((set.json() as { token: string }).token, 'set');
  assert.equal(set.stdout.includes('s3cr3t.token') || set.stderr.includes('s3cr3t.token'), false);
});

test('ctx describe of an unknown context fails with context_not_found listing the names', async () => {
  const { home, keychain } = await withContexts('home-a', 'home-b');
  const result = await hactl(['ctx', 'describe', 'nope'], { home, keychain });
  assert.match(result.stderr, /^context_not_found: /);
  assert.match(result.stderr, /home-a, home-b/);
});

test('ctx use sets the global context', async () => {
  const { home, keychain } = await withContexts('home-a');
  const result = await hactl(['ctx', 'use', 'home-a'], { home, keychain });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(await readJson(join(folderOf(home), 'config.json')), { context: 'home-a' });
});

test('ctx use warns when a project file overrides it, and leaves the project file alone', async () => {
  const { home, keychain } = await withContexts('home-a', 'home-b');
  const proj = await tempDir();
  const projectPath = join(proj, '.hactl.json');
  await writeFile(projectPath, JSON.stringify({ context: 'home-b' }));
  const result = await hactl(['ctx', 'use', 'home-a'], { home, keychain, cwd: proj });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readJson(join(folderOf(home), 'config.json')), { context: 'home-a' });
  assert.match(result.stderr, /"home-b" stays active here because of .*\.hactl\.json/);
  assert.equal(await readFile(projectPath, 'utf8'), JSON.stringify({ context: 'home-b' }));
});

test('ctx use works for a context named like a subcommand', async () => {
  const { home, keychain } = await withContexts('current');
  const result = await hactl(['ctx', 'use', 'current'], { home, keychain });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readJson(join(folderOf(home), 'config.json')), { context: 'current' });
});

test('ctx use of an unknown context fails and leaves the global setting unchanged', async () => {
  const { home, keychain } = await withContexts('home-a');
  await hactl(['ctx', 'use', 'home-a'], { home, keychain });
  const result = await hactl(['ctx', 'use', 'nope'], { home, keychain });
  assert.match(result.stderr, /^context_not_found: /);
  assert.deepEqual(await readJson(join(folderOf(home), 'config.json')), { context: 'home-a' });
});

test('ctx current reports a project selection with its path', async () => {
  const { home, keychain } = await withContexts('home-b');
  const proj = await tempDir();
  await mkdir(join(proj, 'sub'));
  await writeFile(join(proj, '.hactl.json'), JSON.stringify({ context: 'home-b' }));
  const result = await hactl(['ctx', 'current'], { home, keychain, cwd: join(proj, 'sub') });
  assert.deepEqual(result.json(), {
    context: 'home-b',
    source: 'project',
    path: join(proj, '.hactl.json')
  });
});

test('ctx current with nothing selected fails with no_context, suggesting ctx use and listing names', async () => {
  const { home, keychain } = await withContexts('home-a');
  const result = await hactl(['ctx', 'current'], { home, keychain });
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /^no_context: /);
  assert.match(result.stderr, /hactl ctx use <name>/);
  assert.match(result.stderr, /home-a/);
});

test('ctx delete removes the context, its token and its global selection', async () => {
  const { home, keychain } = await withContexts('home-a', 'home-b');
  keychain.tokens.set('home-a', 'token-a');
  await hactl(['ctx', 'use', 'home-a'], { home, keychain });
  const result = await hactl(['ctx', 'delete', 'home-a'], { home, keychain });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(keychain.tokens.has('home-a'), false);
  assert.deepEqual(
    (
      (await readJson(join(folderOf(home), 'contexts.json'))) as { contexts: { name: string }[] }
    ).contexts.map((c) => c.name),
    ['home-b']
  );
  assert.deepEqual(await readJson(join(folderOf(home), 'config.json')), {});
});

test('ctx token-set stores the token from standard input, trimming the trailing newline', async () => {
  const { home, keychain } = await withContexts('home-b');
  const result = await hactl(['ctx', 'token-set', 'home-b'], {
    home,
    keychain,
    tokenInput: 'abc.def\n'
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(keychain.tokens.get('home-b'), 'abc.def');
  assert.equal(result.stdout.includes('abc.def'), false);
});

test('ctx token-set rejects --token with a targeted usage_error', async () => {
  const { home, keychain } = await withContexts('home-b');
  const result = await hactl(['ctx', 'token-set', 'home-b', '--token', 'abc'], { home, keychain });
  assert.match(result.stderr, /^usage_error: the token cannot be passed as a flag/);
  assert.match(result.stderr, /standard input/);
  assert.equal(keychain.tokens.has('home-b'), false);
});

test('ctx token-set with empty input fails with usage_error and stores nothing', async () => {
  const { home, keychain } = await withContexts('home-b');
  const result = await hactl(['ctx', 'token-set', 'home-b'], { home, keychain, tokenInput: '\n' });
  assert.match(result.stderr, /^usage_error: /);
  assert.equal(keychain.tokens.has('home-b'), false);
});

test('ctx token-set without a keychain fails with keychain_unavailable and writes no file', async () => {
  const home = await tempDir();
  const { createKeychain } = await import('../src/keychain/index.ts');
  const keychain = createKeychain('linux', { PATH: await tempDir() });
  await hactl(['ctx', 'set', 'home-b', '--url', 'https://x.example', '--install', 'haos'], {
    home,
    keychain
  });
  const before = await readFile(join(folderOf(home), 'contexts.json'), 'utf8');
  const result = await hactl(['ctx', 'token-set', 'home-b'], {
    home,
    keychain,
    tokenInput: 'abc.def'
  });
  assert.match(result.stderr, /^keychain_unavailable: .*secret-tool/);
  assert.equal(await readFile(join(folderOf(home), 'contexts.json'), 'utf8'), before);
});
