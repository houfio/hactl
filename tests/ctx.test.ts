import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { createKeychain } from '../src/keychain/index.ts';
import { FakeKeychain, hactl, tempDir } from './helpers.ts';

const folderOf = (home: string) => join(home, '.config', 'hactl');
const readJson = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, 'utf8'));
const storedContexts = async (home: string) =>
  ((await readJson(join(folderOf(home), 'contexts.json'))) as { contexts: unknown[] }).contexts;
const noKeychain = async () => createKeychain('linux', { PATH: await tempDir() });

/** A home whose contexts.json defines `names` as haos contexts at https://<name>.example. */
async function withContexts(...names: string[]) {
  const home = await tempDir();
  await mkdir(folderOf(home), { recursive: true });
  const contexts = names.map((name) => ({
    name,
    url: `https://${name}.example`,
    install: { type: 'haos' }
  }));
  await writeFile(join(folderOf(home), 'contexts.json'), JSON.stringify({ contexts }));
  return { home, keychain: new FakeKeychain() };
}

const dockerB = [
  'ctx',
  'set',
  'home-b',
  '--url',
  'https://b.example/',
  '--install',
  'docker',
  '--container',
  'ha',
  '--ssh',
  'lex@server'
];

test('ctx set creates a context, prints its entry and does not switch to it', async () => {
  const home = await tempDir();
  const result = await hactl(dockerB, { home });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await storedContexts(home), [
    {
      name: 'home-b',
      url: 'https://b.example/',
      install: { type: 'docker', container: 'ha' },
      ssh: 'lex@server'
    }
  ]);
  assert.deepEqual(result.json(), {
    name: 'home-b',
    url: 'https://b.example',
    install: { type: 'docker', container: 'ha' },
    ssh: 'lex@server',
    token: 'missing'
  });
  assert.match(result.stderr, /^hint: .*hactl ctx token-set home-b/);
  await assert.rejects(readFile(join(folderOf(home), 'config.json')), /ENOENT/);
});

test('ctx set saves before waiting for keychain status', async () => {
  const { home, keychain } = await withContexts('home-a');
  const started = Promise.withResolvers<void>();
  const unlocked = Promise.withResolvers<void>();
  keychain.has = async (name) => {
    if (name === 'home-b') {
      started.resolve();
      await unlocked.promise;
    }
    return false;
  };
  const first = hactl(dockerB, { home, keychain });
  await started.promise;
  try {
    const second = await hactl(['ctx', 'set', 'home-a', '--url', 'https://new.example'], {
      home,
      keychain
    });
    assert.equal(second.exitCode, 0, second.stderr);
  } finally {
    unlocked.resolve();
  }
  assert.equal((await first).exitCode, 0);
  assert.deepEqual(await readJson(join(folderOf(home), 'contexts.json')), {
    contexts: [
      { name: 'home-a', url: 'https://new.example', install: { type: 'haos' } },
      {
        name: 'home-b',
        url: 'https://b.example/',
        install: { type: 'docker', container: 'ha' },
        ssh: 'lex@server'
      }
    ]
  });
});

test('invalid project settings prevent context, keychain and global selection mutations', async () => {
  const { home, keychain } = await withContexts('home-a');
  const cwd = await tempDir();
  const settings = join(folderOf(home), 'config.json');
  await writeFile(settings, '{"context":"home-a"}');
  await writeFile(join(cwd, '.hactl.json'), '{"unknown":true}');
  const results = await Promise.all(
    [dockerB, ['ctx', 'token-set', 'home-a'], ['ctx', 'use', 'home-a']].map((args) =>
      hactl(args, { home, cwd, keychain, tokenInput: 'new-token' })
    )
  );
  for (const result of results) {
    assert.match(result.stderr, /^config_error:/);
  }
  assert.equal((await storedContexts(home)).length, 1);
  assert.equal(keychain.tokens.size, 0);
  assert.equal(await readFile(settings, 'utf8'), '{"context":"home-a"}');
});

test('ctx use --project does not write when global settings are invalid', async () => {
  const { home, keychain } = await withContexts('home-a');
  const cwd = await tempDir();
  await writeFile(join(folderOf(home), 'config.json'), '{"unknown":true}');
  const result = await hactl(['ctx', 'use', 'home-a', '--project'], { home, cwd, keychain });
  assert.match(result.stderr, /^config_error:/);
  await assert.rejects(readFile(join(cwd, '.hactl.json')), { code: 'ENOENT' });
});

test('ctx set saves a context without ssh', async () => {
  const home = await tempDir();
  const result = await hactl(
    [
      'ctx',
      'set',
      'home-c',
      '--url',
      'https://c.example',
      '--install',
      'docker',
      '--container',
      'ha'
    ],
    { home }
  );
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await storedContexts(home), [
    { name: 'home-c', url: 'https://c.example', install: { type: 'docker', container: 'ha' } }
  ]);
  assert.equal('ssh' in (result.json() as object), false);
});

test('ctx set updates only the given fields', async () => {
  const home = await tempDir();
  await hactl(dockerB, { home });
  assert.equal((await hactl(['ctx', 'set', 'home-b', '--ssh', 'lex@other'], { home })).exitCode, 0);
  assert.deepEqual(await storedContexts(home), [
    {
      name: 'home-b',
      url: 'https://b.example/',
      install: { type: 'docker', container: 'ha' },
      ssh: 'lex@other'
    }
  ]);
  assert.equal((await hactl(['ctx', 'set', 'home-b', '--container', 'ha2'], { home })).exitCode, 0);
  assert.deepEqual((await storedContexts(home))[0], {
    name: 'home-b',
    url: 'https://b.example/',
    install: { type: 'docker', container: 'ha2' },
    ssh: 'lex@other'
  });
});

test('ctx set --install haos drops the container', async () => {
  const home = await tempDir();
  await hactl(dockerB, { home });
  const result = await hactl(['ctx', 'set', 'home-b', '--install', 'haos'], { home });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual((await storedContexts(home))[0], {
    name: 'home-b',
    url: 'https://b.example/',
    install: { type: 'haos' },
    ssh: 'lex@server'
  });
});

test('ctx set --no-ssh removes ssh and keeps the other fields', async () => {
  const home = await tempDir();
  await hactl(dockerB, { home });
  const result = await hactl(['ctx', 'set', 'home-b', '--no-ssh'], { home });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual((await storedContexts(home))[0], {
    name: 'home-b',
    url: 'https://b.example/',
    install: { type: 'docker', container: 'ha' }
  });
});

test('ctx set --no-ssh with --ssh fails with usage_error and writes nothing', async () => {
  const home = await tempDir();
  await hactl(dockerB, { home });
  const before = await readFile(join(folderOf(home), 'contexts.json'), 'utf8');
  const result = await hactl(['ctx', 'set', 'home-b', '--no-ssh', '--ssh', 'x@y'], { home });
  assert.match(result.stderr, /^usage_error: --ssh and --no-ssh/);
  assert.equal(await readFile(join(folderOf(home), 'contexts.json'), 'utf8'), before);
});

test('ctx set --component saves the allowlist and prints it in the entry', async () => {
  const home = await tempDir();
  const result = await hactl(
    [...dockerB, '--component', 'my_integration', '--component', 'other_one'],
    { home }
  );
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await storedContexts(home), [
    {
      name: 'home-b',
      url: 'https://b.example/',
      install: { type: 'docker', container: 'ha' },
      ssh: 'lex@server',
      components: ['my_integration', 'other_one']
    }
  ]);
  assert.deepEqual((result.json() as { components: unknown }).components, [
    'my_integration',
    'other_one'
  ]);
});

test('ctx set --component replaces the whole allowlist; other updates keep it', async () => {
  const home = await tempDir();
  await hactl([...dockerB, '--component', 'one', '--component', 'two'], { home });
  const replaced = await hactl(['ctx', 'set', 'home-b', '--component', 'three'], { home });
  assert.equal(replaced.exitCode, 0, replaced.stderr);
  assert.deepEqual((await storedContexts(home))[0], {
    name: 'home-b',
    url: 'https://b.example/',
    install: { type: 'docker', container: 'ha' },
    ssh: 'lex@server',
    components: ['three']
  });
  const kept = await hactl(['ctx', 'set', 'home-b', '--ssh', 'lex@other'], { home });
  assert.equal(kept.exitCode, 0, kept.stderr);
  assert.deepEqual((await storedContexts(home))[0], {
    name: 'home-b',
    url: 'https://b.example/',
    install: { type: 'docker', container: 'ha' },
    ssh: 'lex@other',
    components: ['three']
  });
});

test('ctx set --no-components removes the allowlist', async () => {
  const home = await tempDir();
  await hactl([...dockerB, '--component', 'one'], { home });
  const result = await hactl(['ctx', 'set', 'home-b', '--no-components'], { home });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual((await storedContexts(home))[0], {
    name: 'home-b',
    url: 'https://b.example/',
    install: { type: 'docker', container: 'ha' },
    ssh: 'lex@server'
  });
  assert.equal('components' in (result.json() as object), false);
});

test('ctx set --component with --no-components fails with usage_error and writes nothing', async () => {
  const home = await tempDir();
  await hactl([...dockerB, '--component', 'one'], { home });
  const before = await readFile(join(folderOf(home), 'contexts.json'), 'utf8');
  const result = await hactl(['ctx', 'set', 'home-b', '--component', 'two', '--no-components'], {
    home
  });
  assert.match(result.stderr, /^usage_error: --component and --no-components/);
  assert.equal(await readFile(join(folderOf(home), 'contexts.json'), 'utf8'), before);
});

for (const domain of ['../x', 'Has_Caps', 'a b', '', 'dom-ain', 'domain/path']) {
  test(`ctx set --component "${domain}" fails with usage_error and writes nothing`, async () => {
    const home = await tempDir();
    const result = await hactl([...dockerB, '--component', domain], { home });
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^usage_error: /);
    await assert.rejects(readFile(join(folderOf(home), 'contexts.json')), /ENOENT/);
  });
}

test('ctx set --component with a duplicate domain fails with usage_error', async () => {
  const home = await tempDir();
  const result = await hactl([...dockerB, '--component', 'one', '--component', 'one'], { home });
  assert.match(result.stderr, /^usage_error: /);
  await assert.rejects(readFile(join(folderOf(home), 'contexts.json')), /ENOENT/);
});

test('ctx list shows the allowlist', async () => {
  const home = await tempDir();
  await hactl([...dockerB, '--component', 'my_integration'], { home });
  const result = await hactl(['ctx', 'list'], { home });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual((result.json() as { components?: string[] }[])[0]?.components, [
    'my_integration'
  ]);
});

for (const [label, args, pattern] of [
  [
    'an invalid name',
    ['ctx', 'set', 'Home_B', '--url', 'https://x', '--install', 'haos'],
    /invalid context name/
  ],
  ['--install missing on create', ['ctx', 'set', 'new-one', '--url', 'https://x'], /--install/],
  ['--url missing on create', ['ctx', 'set', 'new-one', '--install', 'haos'], /--url/],
  [
    '--container missing for docker',
    ['ctx', 'set', 'd', '--url', 'https://x', '--install', 'docker'],
    /docker contexts require --container/
  ],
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

test('ctx alone prints its help, listing exactly the subcommands', async () => {
  const result = await hactl(['ctx'], { home: await tempDir() });
  assert.equal(result.exitCode, 0, result.stderr);
  const commands = result.stdout.slice(result.stdout.indexOf('COMMANDS'));
  const listed = [...commands.matchAll(/^ {2}(\S+)/gm)].map((match) => match[1]);
  assert.deepEqual(listed, ['list', 'use', 'set', 'delete', 'token-set', 'verify']);
});

test('ctx list prints every entry and marks only the active one', async () => {
  const { home, keychain } = await withContexts('home-a', 'home-b');
  keychain.tokens.set('home-b', 'x.y');
  await hactl(['ctx', 'use', 'home-b'], { home, keychain });
  const result = await hactl(['ctx', 'list'], { home, keychain });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    {
      name: 'home-a',
      url: 'https://home-a.example',
      install: { type: 'haos' },
      token: 'missing'
    },
    {
      name: 'home-b',
      url: 'https://home-b.example',
      install: { type: 'haos' },
      token: 'set',
      active: { source: 'global', path: join(folderOf(home), 'config.json') }
    }
  ]);
});

test('ctx list with no contexts file prints an empty list', async () => {
  const result = await hactl(['ctx', 'list'], { home: await tempDir() });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.json(), []);
});

test('ctx list shows a project selection with its path', async () => {
  const { home, keychain } = await withContexts('home-a', 'home-b');
  const proj = await tempDir();
  await mkdir(join(proj, 'sub'));
  await writeFile(join(proj, '.hactl.json'), JSON.stringify({ context: 'home-b' }));
  const result = await hactl(['ctx', 'list'], { home, keychain, cwd: join(proj, 'sub') });
  const active = (result.json() as { name: string; active: unknown }[]).map((e) => [
    e.name,
    e.active
  ]);
  assert.deepEqual(active, [
    ['home-a', undefined],
    ['home-b', { source: 'project', path: join(proj, '.hactl.json') }]
  ]);
});

test('ctx list without a keychain succeeds with token unknown', async () => {
  const { home } = await withContexts('home-a');
  const result = await hactl(['ctx', 'list'], { home, keychain: await noKeychain() });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((result.json() as { token: string }[])[0]?.token, 'unknown');
});

test('ctx list with an undefined selection fails with context_not_found naming the file', async () => {
  const { home, keychain } = await withContexts('home-a');
  const proj = await tempDir();
  await writeFile(join(proj, '.hactl.json'), JSON.stringify({ context: 'nope' }));
  const result = await hactl(['ctx', 'list'], { home, keychain, cwd: proj });
  assert.equal(result.stdout, '');
  assert.ok(result.stderr.startsWith('context_not_found: '));
  assert.ok(result.stderr.includes(join(proj, '.hactl.json')));
  assert.match(result.stderr, /home-a/);
});

test('ctx list marks the context HACTL_CONTEXT selects, ahead of a project file', async () => {
  const { home, keychain } = await withContexts('home-a', 'home-b');
  const proj = await tempDir();
  await writeFile(join(proj, '.hactl.json'), JSON.stringify({ context: 'home-b' }));
  const result = await hactl(['ctx', 'list'], {
    home,
    keychain,
    cwd: proj,
    env: { HACTL_CONTEXT: 'home-a' }
  });
  assert.equal(result.exitCode, 0, result.stderr);
  const active = (result.json() as { name: string; active: unknown }[]).map((e) => [
    e.name,
    e.active
  ]);
  assert.deepEqual(active, [
    ['home-a', { source: 'env' }],
    ['home-b', undefined]
  ]);
});

test('ctx list with HACTL_TOKEN but no HACTL_CONTEXT keeps the file selection', async () => {
  const { home, keychain } = await withContexts('home-a');
  keychain.tokens.set('home-a', 'x.y');
  await hactl(['ctx', 'use', 'home-a'], { home, keychain });
  const result = await hactl(['ctx', 'list'], { home, keychain, env: { HACTL_TOKEN: 'e.f' } });
  assert.equal(result.exitCode, 0, result.stderr);
  const [entry] = result.json() as { token: string; active: unknown }[];
  assert.equal(entry?.token, 'set');
  assert.deepEqual(entry?.active, {
    source: 'global',
    path: join(folderOf(home), 'config.json')
  });
});

test('--context is not accepted', async () => {
  const { home, keychain } = await withContexts('home-a');
  const flag = await hactl(['ctx', 'list', '--context', 'home-a'], { home, keychain });
  assert.match(flag.stderr, /^usage_error: /);
});

test('ctx list with an env token shows env for it, and unknown without a keychain', async () => {
  const { home } = await withContexts('home-a', 'home-b');
  const result = await hactl(['ctx', 'list'], {
    home,
    keychain: await noKeychain(),
    env: { HACTL_CONTEXT: 'home-b', HACTL_TOKEN: 'env-secret' }
  });
  assert.equal(result.exitCode, 0, result.stderr);
  const states = (result.json() as { name: string; token: string }[]).map((e) => [e.name, e.token]);
  assert.deepEqual(states, [
    ['home-a', 'unknown'],
    ['home-b', 'env']
  ]);
  assert.equal(result.stdout.includes('env-secret'), false);
});

test('bare `ctx <name>` fails with usage_error and switches nothing', async () => {
  const { home, keychain } = await withContexts('home-a');
  const result = await hactl(['ctx', 'home-a'], { home, keychain });
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^usage_error: /);
  await assert.rejects(readFile(join(folderOf(home), 'config.json')), /ENOENT/);
});

test('ctx use sets the global context and prints the entry', async () => {
  const { home, keychain } = await withContexts('home-a');
  const result = await hactl(['ctx', 'use', 'home-a'], { home, keychain });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(await readJson(join(folderOf(home), 'config.json')), { context: 'home-a' });
  assert.deepEqual((result.json() as { active: unknown }).active, {
    source: 'global',
    path: join(folderOf(home), 'config.json')
  });
});

test('ctx use under an overriding project file prints no active and warns', async () => {
  const { home, keychain } = await withContexts('home-a', 'home-b');
  const proj = await tempDir();
  const projectPath = join(proj, '.hactl.json');
  await writeFile(projectPath, JSON.stringify({ context: 'home-b' }));
  const result = await hactl(['ctx', 'use', 'home-a'], { home, keychain, cwd: proj });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readJson(join(folderOf(home), 'config.json')), { context: 'home-a' });
  assert.ok(!('active' in (result.json() as object)));
  assert.match(result.stderr, /"home-b" stays active here because of .*\.hactl\.json/);
  assert.equal(await readFile(projectPath, 'utf8'), JSON.stringify({ context: 'home-b' }));
});

test('ctx use under HACTL_CONTEXT prints no active and warns naming the variable', async () => {
  const { home, keychain } = await withContexts('home-a', 'home-b');
  const result = await hactl(['ctx', 'use', 'home-a'], {
    home,
    keychain,
    env: { HACTL_CONTEXT: 'home-b' }
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readJson(join(folderOf(home), 'config.json')), { context: 'home-a' });
  assert.ok(!('active' in (result.json() as object)));
  assert.match(result.stderr, /"home-b" stays active because of HACTL_CONTEXT/);
});

test('ctx use --project under HACTL_CONTEXT writes the file and warns naming the variable', async () => {
  const { home, keychain } = await withContexts('home-a', 'home-b');
  const proj = await tempDir();
  const projectPath = join(proj, '.hactl.json');
  const result = await hactl(['ctx', 'use', 'home-b', '--project'], {
    home,
    keychain,
    cwd: proj,
    env: { HACTL_CONTEXT: 'home-a' }
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readJson(projectPath), { context: 'home-b' });
  assert.ok(!('active' in (result.json() as object)));
  assert.match(result.stderr, /HACTL_CONTEXT/);
});

test('ctx use --project writes .hactl.json in the folder and leaves the global one', async () => {
  const { home, keychain } = await withContexts('home-a', 'home-b');
  await hactl(['ctx', 'use', 'home-a'], { home, keychain });
  const proj = await tempDir();
  const projectPath = join(proj, '.hactl.json');
  const result = await hactl(['ctx', 'use', 'home-b', '--project'], { home, keychain, cwd: proj });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(await readJson(projectPath), { context: 'home-b' });
  assert.deepEqual(await readJson(join(folderOf(home), 'config.json')), { context: 'home-a' });
  assert.deepEqual((result.json() as { active: unknown }).active, {
    source: 'project',
    path: projectPath
  });
});

test('ctx use --project writes nothing for an unknown context or over an invalid file', async () => {
  const { home, keychain } = await withContexts('home-a');
  const proj = await tempDir();
  const projectPath = join(proj, '.hactl.json');
  const options = { home, keychain, cwd: proj };
  const unknown = await hactl(['ctx', 'use', 'nope', '--project'], options);
  assert.match(unknown.stderr, /^context_not_found: /);
  await assert.rejects(readFile(projectPath), /ENOENT/);

  await writeFile(projectPath, '{"url":"x"}');
  const invalid = await hactl(['ctx', 'use', 'home-a', '--project'], options);
  assert.match(invalid.stderr, /^config_error: /);
  assert.equal(await readFile(projectPath, 'utf8'), '{"url":"x"}');
});

test('ctx use works for a context named like a subcommand', async () => {
  const { home, keychain } = await withContexts('list');
  const result = await hactl(['ctx', 'use', 'list'], { home, keychain });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readJson(join(folderOf(home), 'config.json')), { context: 'list' });
});

test('ctx use of an unknown context fails and leaves the global setting unchanged', async () => {
  const { home, keychain } = await withContexts('home-a');
  await hactl(['ctx', 'use', 'home-a'], { home, keychain });
  const result = await hactl(['ctx', 'use', 'nope'], { home, keychain });
  assert.match(result.stderr, /^context_not_found: /);
  assert.deepEqual(await readJson(join(folderOf(home), 'config.json')), { context: 'home-a' });
});

test('ctx delete removes the context, token and selection, printing the entry as it was', async () => {
  const { home, keychain } = await withContexts('home-a', 'home-b');
  keychain.tokens.set('home-a', 'token-a');
  await hactl(['ctx', 'use', 'home-a'], { home, keychain });
  const result = await hactl(['ctx', 'delete', 'home-a'], { home, keychain });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    name: 'home-a',
    url: 'https://home-a.example',
    install: { type: 'haos' },
    token: 'set',
    active: { source: 'global', path: join(folderOf(home), 'config.json') }
  });
  assert.equal(keychain.tokens.has('home-a'), false);
  assert.deepEqual(
    ((await storedContexts(home)) as { name: string }[]).map((c) => c.name),
    ['home-b']
  );
  assert.deepEqual(await readJson(join(folderOf(home), 'config.json')), {});
});

test('ctx delete with an environment token deletes the stored token and prints the entry as it was', async () => {
  const { home, keychain } = await withContexts('home-b');
  keychain.tokens.set('home-b', 'stored');
  const result = await hactl(['ctx', 'delete', 'home-b'], {
    home,
    keychain,
    env: { HACTL_CONTEXT: 'home-b', HACTL_TOKEN: 'env-secret' }
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    name: 'home-b',
    url: 'https://home-b.example',
    install: { type: 'haos' },
    token: 'env',
    active: { source: 'env' }
  });
  assert.equal(keychain.tokens.has('home-b'), false);
  assert.deepEqual(await storedContexts(home), []);
});

test('ctx delete of an unknown context fails with context_not_found listing the names', async () => {
  const { home, keychain } = await withContexts('home-a', 'home-b');
  const result = await hactl(['ctx', 'delete', 'nope'], { home, keychain });
  assert.match(result.stderr, /^context_not_found: /);
  assert.match(result.stderr, /home-a, home-b/);
});

test('ctx token-set stores the token from standard input and prints the entry', async () => {
  const { home, keychain } = await withContexts('home-b');
  const result = await hactl(['ctx', 'token-set', 'home-b'], {
    home,
    keychain,
    tokenInput: 'abc.def\n'
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(keychain.tokens.get('home-b'), 'abc.def');
  assert.equal((result.json() as { token: string }).token, 'set');
  assert.equal(result.stdout.includes('abc.def'), false);
});

test('ctx token-set stores in the keychain while the entry shows the env token', async () => {
  const { home, keychain } = await withContexts('home-b');
  const result = await hactl(['ctx', 'token-set', 'home-b'], {
    home,
    keychain,
    env: { HACTL_CONTEXT: 'home-b', HACTL_TOKEN: 'env-secret' },
    tokenInput: 'abc.def\n'
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(keychain.tokens.get('home-b'), 'abc.def');
  assert.equal((result.json() as { token: string }).token, 'env');
  assert.equal(result.stdout.includes('abc.def'), false);
  assert.equal(result.stdout.includes('env-secret'), false);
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
  const { home } = await withContexts('home-b');
  const before = await readFile(join(folderOf(home), 'contexts.json'), 'utf8');
  const result = await hactl(['ctx', 'token-set', 'home-b'], {
    home,
    keychain: await noKeychain(),
    tokenInput: 'abc.def'
  });
  assert.match(result.stderr, /^keychain_unavailable: .*secret-tool/);
  assert.equal(await readFile(join(folderOf(home), 'contexts.json'), 'utf8'), before);
});
