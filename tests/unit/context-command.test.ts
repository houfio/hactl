import assert from 'node:assert/strict';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { withAccount, withConfiguration, withProject } from '../../src/local/guard.ts';
import { createKeychain } from '../../src/local/keychain/index.ts';
import { tempDir } from '../temp-dir.ts';
import { FakeKeychain, hactl, setup } from './helpers.ts';

const folderOf = (home: string) => join(home, '.config', 'hactl');
const readJson = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, 'utf8'));
const storedContexts = async (home: string) =>
  ((await readJson(join(folderOf(home), 'contexts.json'))) as { contexts: unknown[] }).contexts;
const noKeychain = async () => createKeychain('linux', { PATH: await tempDir() });

/** A home whose contexts.json defines `names` as contexts at https://<name>.example. */
async function withContexts(...names: string[]) {
  const home = await tempDir();
  await mkdir(folderOf(home), { recursive: true });
  const contexts = names.map((name) => ({
    name,
    mode: 'read-only',
    url: `https://${name}.example`
  }));
  await writeFile(join(folderOf(home), 'contexts.json'), JSON.stringify({ contexts }));
  return { home, keychain: new FakeKeychain() };
}

const dockerB = [
  'context',
  'set',
  'home-b',
  '--mode',
  'read-only',
  '--url',
  'https://b.example/',
  '--install',
  'docker',
  '--container',
  'ha',
  '--ssh',
  'lex@server'
];

test('concurrent first creations keep both profiles and select only the first saved name', async () => {
  const home = await tempDir();
  const results = await Promise.all(
    ['a', 'b'].map((name) =>
      hactl(['context', 'set', name, '--url', `https://${name}.example`, '--mode', 'read-only'], {
        home
      })
    )
  );
  for (const result of results) assert.equal(result.exitCode, 0, result.stderr);
  const names = ((await storedContexts(home)) as { name: string }[]).map((profile) => profile.name);
  assert.deepEqual([...names].sort(), ['a', 'b']);
  assert.deepEqual(await readJson(join(folderOf(home), 'config.json')), { context: names[0] });
  assert.equal(results.filter((result) => 'active' in (result.json() as object)).length, 1);
});

test('concurrent edits, creation and deletion merge against the latest profiles', async () => {
  const deps = await withContexts('a', 'b', 'c');
  const results = await Promise.all(
    [
      ['context', 'set', 'a', '--mode', 'read-write'],
      ['context', 'set', 'b', '--url', 'https://updated.example'],
      ['context', 'delete', 'c'],
      dockerB
    ].map((args) => hactl(args, deps))
  );
  for (const result of results) assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await storedContexts(deps.home), [
    { name: 'a', mode: 'read-write', url: 'https://a.example' },
    { name: 'b', mode: 'read-only', url: 'https://updated.example' },
    {
      name: 'home-b',
      mode: 'read-only',
      url: 'https://b.example/',
      ssh: { target: 'lex@server', install: 'docker', container: 'ha' }
    }
  ]);
});

for (const target of ['a', 'b']) {
  test(`selection of ${target} during deletion of a revalidates after the delete`, async () => {
    const deps = await withContexts('a', 'b');
    await hactl(['context', 'use', 'a'], deps);
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    deps.keychain.delete = async () => {
      started.resolve();
      await finish.promise;
    };
    const deleting = hactl(['context', 'delete', 'a'], deps);
    await started.promise;
    const selecting = hactl(['context', 'use', target], deps);
    finish.resolve();
    const [removed, selected] = await Promise.all([deleting, selecting]);
    assert.equal(removed.exitCode, 0, removed.stderr);
    if (target === 'a') assert.match(selected.stderr, /^context_not_found:/);
    else assert.equal(selected.exitCode, 0, selected.stderr);
    assert.deepEqual(
      await readJson(join(folderOf(deps.home), 'config.json')),
      target === 'a' ? {} : { context: 'b' }
    );
  });
}

test('an interrupted lock requires explicit recovery, and cleanup leaves a replacement owner alone', async (t) => {
  const deps = await withContexts('a');
  const folder = folderOf(deps.home);
  const lock = join(folder, '.hactl-config.lock');
  await withConfiguration(folder, async () => {
    await writeFile(lock, '123 another-owner');
  });
  let time = 0;
  t.mock.method(Date, 'now', () => (time += 13_000));
  const select = () => hactl(['context', 'use', 'a'], deps);
  assert.match((await select()).stderr, /^conflict:.*\nhint: .*stopped/);
  assert.equal(await readFile(lock, 'utf8'), '123 another-owner');
  await unlink(lock);
  assert.equal((await select()).exitCode, 0);
});

test('busy configuration blocks mutations, not reads or other config directories', async (t) => {
  const deps = await withContexts('a', 'b');
  const folder = folderOf(deps.home);
  let time = 0;
  t.mock.method(Date, 'now', () => (time += 13_000));
  await withConfiguration(folder, async () => {
    const results = await Promise.all(
      [
        ['context', 'use', 'a'],
        ['context', 'use', 'a', '--project'],
        ['context', 'delete', 'a'],
        dockerB
      ].map((args) => hactl(args, deps))
    );
    for (const result of results) {
      assert.match(result.stderr, /^conflict:.*\nhint: .*\.hactl-config\.lock.*stopped/);
      assert.equal(result.stdout, '');
    }
    assert.equal((await hactl(['context', 'list'], deps)).exitCode, 0);
    const other = await hactl(dockerB, { ...deps, env: { XDG_CONFIG_HOME: await tempDir() } });
    assert.equal(other.exitCode, 0, other.stderr);
  });
  assert.equal((await hactl(dockerB, deps)).exitCode, 0);
});

test('project selection coordinates different config roots and preserves the workspace', async (t) => {
  const one = await withContexts('a');
  const two = await withContexts('b');
  const cwd = await tempDir();
  const path = join(cwd, '.hactl.json');
  await writeFile(path, JSON.stringify({ workspace: './ha' }));
  const select = (home: string, name: string) =>
    hactl(['context', 'use', name, '--project'], { home, cwd });
  let time = 0;
  const clock = t.mock.method(Date, 'now', () => (time += 13_000));
  await withProject(path, async () => {
    assert.match((await select(two.home, 'b')).stderr, /^conflict:.*project settings/);
    assert.equal((await hactl(['context', 'use', 'a'], one)).exitCode, 0);
  });
  clock.mock.restore();
  const results = await Promise.all([select(one.home, 'a'), select(two.home, 'b')]);
  for (const result of results) assert.equal(result.exitCode, 0, result.stderr);
  const project = (await readJson(path)) as { context: string; workspace: string };
  assert.ok(['a', 'b'].includes(project.context));
  assert.equal(project.workspace, './ha');
});

test('an account lock blocks only its own profile, and failed commands release both locks', async (t) => {
  const deps = await withContexts('a', 'b');
  let time = 0;
  t.mock.method(Date, 'now', () => (time += 13_000));
  await withAccount(deps.home, 'a', async () => {
    const blocked = await hactl(['context', 'set', 'a', '--mode', 'read-write'], deps);
    assert.match(blocked.stderr, /^conflict:.*credential/);
    assert.equal((await hactl(['context', 'set', 'b', '--mode', 'read-write'], deps)).exitCode, 0);
  });
  const invalid = await hactl(['context', 'set', 'a', '--ssh', 'host'], deps);
  assert.match(invalid.stderr, /^usage_error:/);
  assert.equal((await hactl(['context', 'set', 'a', '--mode', 'read-write'], deps)).exitCode, 0);
});

test('context set selects the first profile globally and reports it', async () => {
  const home = await tempDir();
  const result = await hactl(dockerB, { home });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await storedContexts(home), [
    {
      name: 'home-b',
      mode: 'read-only',
      url: 'https://b.example/',
      ssh: { target: 'lex@server', install: 'docker', container: 'ha' }
    }
  ]);
  assert.deepEqual(result.json(), {
    name: 'home-b',
    mode: 'read-only',
    url: 'https://b.example',
    ssh: { target: 'lex@server', install: 'docker', container: 'ha' },
    active: { source: 'global', path: join(folderOf(home), 'config.json') },
    auth: 'missing'
  });
  assert.match(result.stderr, /^hint: .*hactl context login home-b/);
  assert.deepEqual(await readJson(join(folderOf(home), 'config.json')), { context: 'home-b' });
});

test('context use --project does not write when global settings are invalid', async () => {
  const { home, keychain } = await withContexts('home-a');
  const cwd = await tempDir();
  await writeFile(join(folderOf(home), 'config.json'), '{"unknown":true}');
  const result = await hactl(['context', 'use', 'home-a', '--project'], { home, cwd, keychain });
  assert.match(result.stderr, /^config_error:/);
  await assert.rejects(readFile(join(cwd, '.hactl.json')), { code: 'ENOENT' });
});

test('context set saves a context without ssh', async () => {
  const home = await tempDir();
  const result = await hactl(
    ['context', 'set', 'home-c', '--mode', 'read-only', '--url', 'https://c.example'],
    { home }
  );
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await storedContexts(home), [
    { name: 'home-c', mode: 'read-only', url: 'https://c.example' }
  ]);
  assert.equal('ssh' in (result.json() as object), false);
});

test('first setup respects overrides and does not reselect after deletion', async () => {
  const home = await tempDir();
  const created = await hactl(dockerB, { home, env: { HACTL_CONTEXT: 'other' } });
  assert.equal(created.exitCode, 0, created.stderr);
  assert.equal('active' in (created.json() as object), false);
  const path = join(folderOf(home), 'config.json');
  assert.deepEqual(await readJson(path), { context: 'home-b' });
  assert.equal((await hactl(['context', 'delete', 'home-b'], { home })).exitCode, 0);
  const next = await hactl(
    ['context', 'set', 'other', '--mode', 'read-only', '--url', 'https://other.example'],
    { home }
  );
  assert.equal(next.exitCode, 0, next.stderr);
  assert.deepEqual(await readJson(path), {});
});

test('a mode-only update keeps the connection and SSH details', async () => {
  const home = await tempDir();
  await hactl(dockerB, { home });
  const result = await hactl(['context', 'set', 'home-b', '--mode', 'read-write'], { home });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((result.json() as { mode: string }).mode, 'read-write');
  assert.deepEqual(await storedContexts(home), [
    {
      name: 'home-b',
      url: 'https://b.example/',
      mode: 'read-write',
      ssh: { target: 'lex@server', install: 'docker', container: 'ha' }
    }
  ]);
});

for (const mode of [undefined, 'unknown']) {
  test(`context set cannot rewrite a file with mode ${mode}`, async () => {
    const { home } = await withContexts('home-a');
    const path = join(folderOf(home), 'contexts.json');
    const original = JSON.stringify({
      contexts: [{ name: 'home-a', url: 'https://a.example', mode }]
    });
    await writeFile(path, original);
    const result = await hactl(['context', 'set', 'home-a', '--mode', 'read-only'], { home });
    assert.match(result.stderr, /^config_error: .*contexts\.json.*mode/s);
    assert.equal(await readFile(path, 'utf8'), original);
  });
}

test('context set updates only the given fields', async () => {
  const home = await tempDir();
  await hactl(dockerB, { home });
  assert.equal(
    (await hactl(['context', 'set', 'home-b', '--ssh', 'lex@other'], { home })).exitCode,
    0
  );
  assert.deepEqual(await storedContexts(home), [
    {
      name: 'home-b',
      mode: 'read-only',
      url: 'https://b.example/',
      ssh: { target: 'lex@other', install: 'docker', container: 'ha' }
    }
  ]);
  assert.equal(
    (await hactl(['context', 'set', 'home-b', '--container', 'ha2'], { home })).exitCode,
    0
  );
  assert.deepEqual((await storedContexts(home))[0], {
    name: 'home-b',
    mode: 'read-only',
    url: 'https://b.example/',
    ssh: { target: 'lex@other', install: 'docker', container: 'ha2' }
  });
});

test('context set --install haos drops the container', async () => {
  const home = await tempDir();
  await hactl(dockerB, { home });
  const result = await hactl(['context', 'set', 'home-b', '--install', 'haos'], { home });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual((await storedContexts(home))[0], {
    name: 'home-b',
    mode: 'read-only',
    url: 'https://b.example/',
    ssh: { target: 'lex@server', install: 'haos' }
  });
});

test('context set --no-ssh removes ssh and keeps the other fields', async () => {
  const home = await tempDir();
  await hactl(dockerB, { home });
  const result = await hactl(['context', 'set', 'home-b', '--no-ssh'], { home });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual((await storedContexts(home))[0], {
    name: 'home-b',
    mode: 'read-only',
    url: 'https://b.example/'
  });
});

test('context set --no-ssh with --ssh fails with usage_error and writes nothing', async () => {
  const home = await tempDir();
  await hactl(dockerB, { home });
  const before = await readFile(join(folderOf(home), 'contexts.json'), 'utf8');
  const result = await hactl(['context', 'set', 'home-b', '--no-ssh', '--ssh', 'x@y'], { home });
  assert.match(result.stderr, /^usage_error: --no-ssh/);
  assert.equal(await readFile(join(folderOf(home), 'contexts.json'), 'utf8'), before);
});

test('the removed --component and --no-components flags fail with usage_error', async () => {
  const home = await tempDir();
  await Promise.all(
    ['--component', '--no-components'].map(async (flag) => {
      const result = await hactl([...dockerB, flag, ...(flag === '--component' ? ['x'] : [])], {
        home
      });
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /^usage_error/);
    })
  );
  await assert.rejects(readFile(join(folderOf(home), 'contexts.json')), /ENOENT/);
});

for (const [label, args, pattern] of [
  [
    'an invalid name',
    ['context', 'set', 'Home_B', '--mode', 'read-only', '--url', 'https://x', '--install', 'haos'],
    /invalid context name/
  ],
  [
    '--install missing for SSH',
    ['context', 'set', 'new-one', '--mode', 'read-only', '--url', 'https://x', '--ssh', 'host'],
    /--install/
  ],
  [
    '--install without SSH',
    ['context', 'set', 'new-one', '--mode', 'read-only', '--url', 'https://x', '--install', 'haos'],
    /--ssh/
  ],
  ['--url missing on create', ['context', 'set', 'new-one', '--mode', 'read-only'], /--url/],
  ['--mode missing on create', ['context', 'set', 'new-one', '--url', 'https://x'], /--mode/],
  [
    'unknown mode',
    ['context', 'set', 'new-one', '--url', 'https://x', '--mode', 'unknown'],
    /--mode/
  ],
  [
    '--container missing for docker',
    [
      'context',
      'set',
      'd',
      '--mode',
      'read-only',
      '--url',
      'https://x',
      '--ssh',
      'host',
      '--install',
      'docker'
    ],
    /docker contexts require --container/
  ],
  [
    '--container on haos',
    [
      'context',
      'set',
      'h',
      '--mode',
      'read-only',
      '--url',
      'https://x',
      '--ssh',
      'host',
      '--install',
      'haos',
      '--container',
      'c'
    ],
    /--container only applies to docker/
  ],
  ['an invalid url', ['context', 'set', 'h', '--mode', 'read-only', '--url', 'nope'], /url/]
] as const) {
  test(`context set fails with usage_error for ${label}, writing nothing`, async () => {
    const home = await tempDir();
    const result = await hactl(args, { home });
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^usage_error: /);
    assert.match(result.stderr, pattern);
    await assert.rejects(readFile(join(folderOf(home), 'contexts.json')), /ENOENT/);
  });
}

test('context list prints every entry and marks only the active one', async () => {
  const { home, keychain } = await withContexts('home-a', 'home-b');
  keychain.tokens.set('home-b', 'x.y');
  await hactl(['context', 'use', 'home-b'], { home, keychain });
  const result = await hactl(['context', 'list'], { home, keychain });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    {
      name: 'home-a',
      mode: 'read-only',
      url: 'https://home-a.example',
      auth: 'missing'
    },
    {
      name: 'home-b',
      mode: 'read-only',
      url: 'https://home-b.example',
      auth: 'token',
      active: { source: 'global', path: join(folderOf(home), 'config.json') }
    }
  ]);
});

test('context list shows a project selection with its path', async () => {
  const { home, keychain } = await withContexts('home-a', 'home-b');
  const proj = await tempDir();
  await mkdir(join(proj, 'sub'));
  await writeFile(join(proj, '.hactl.json'), JSON.stringify({ context: 'home-b' }));
  const result = await hactl(['context', 'list'], { home, keychain, cwd: join(proj, 'sub') });
  const active = (result.json() as { name: string; active: unknown }[]).map((e) => [
    e.name,
    e.active
  ]);
  assert.deepEqual(active, [
    ['home-a', undefined],
    ['home-b', { source: 'project', path: join(proj, '.hactl.json') }]
  ]);
});

test('context list without a keychain succeeds with auth unknown', async () => {
  const { home } = await withContexts('home-a');
  const result = await hactl(['context', 'list'], { home, keychain: await noKeychain() });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((result.json() as { auth: string }[])[0]?.auth, 'unknown');
});

test('context list with an undefined selection fails with context_not_found naming the file', async () => {
  const { home, keychain } = await withContexts('home-a');
  const proj = await tempDir();
  await writeFile(join(proj, '.hactl.json'), JSON.stringify({ context: 'nope' }));
  const result = await hactl(['context', 'list'], { home, keychain, cwd: proj });
  assert.equal(result.stdout, '');
  assert.ok(result.stderr.startsWith('context_not_found: '));
  assert.ok(result.stderr.includes(join(proj, '.hactl.json')));
  assert.match(result.stderr, /home-a/);
});

test('context use sets the global context and prints the entry', async () => {
  const { home, keychain } = await withContexts('home-a');
  const result = await hactl(['context', 'use', 'home-a'], { home, keychain });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(await readJson(join(folderOf(home), 'config.json')), { context: 'home-a' });
  assert.deepEqual((result.json() as { active: unknown }).active, {
    source: 'global',
    path: join(folderOf(home), 'config.json')
  });
});

test('context use --project writes .hactl.json in the folder and leaves the global one', async () => {
  const { home, keychain } = await withContexts('home-a', 'home-b');
  await hactl(['context', 'use', 'home-a'], { home, keychain });
  const proj = await tempDir();
  const projectPath = join(proj, '.hactl.json');
  const result = await hactl(['context', 'use', 'home-b', '--project'], {
    home,
    keychain,
    cwd: proj
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(await readJson(projectPath), { context: 'home-b' });
  assert.deepEqual(await readJson(join(folderOf(home), 'config.json')), { context: 'home-a' });
  assert.deepEqual((result.json() as { active: unknown }).active, {
    source: 'project',
    path: projectPath
  });
});

test('context use --project preserves the local workspace without copying it to children', async () => {
  const { home, keychain } = await withContexts('home-a');
  const root = await tempDir();
  const child = join(root, 'tools');
  await mkdir(child);
  await writeFile(join(root, '.hactl.json'), '{"workspace":"./ha"}');
  const select = async (cwd: string) => {
    const result = await hactl(['context', 'use', 'home-a', '--project'], { home, keychain, cwd });
    assert.equal(result.exitCode, 0, result.stderr);
    return readJson(join(cwd, '.hactl.json'));
  };
  assert.deepEqual(await select(root), { context: 'home-a', workspace: './ha' });
  assert.deepEqual(await select(child), { context: 'home-a' });
});

test('context use --project writes nothing for an unknown context or over an invalid file', async () => {
  const { home, keychain } = await withContexts('home-a');
  const proj = await tempDir();
  const projectPath = join(proj, '.hactl.json');
  const options = { home, keychain, cwd: proj };
  const unknown = await hactl(['context', 'use', 'nope', '--project'], options);
  assert.match(unknown.stderr, /^context_not_found: /);
  await assert.rejects(readFile(projectPath), /ENOENT/);

  await writeFile(projectPath, '{"url":"x"}');
  const invalid = await hactl(['context', 'use', 'home-a', '--project'], options);
  assert.match(invalid.stderr, /^config_error: /);
  assert.equal(await readFile(projectPath, 'utf8'), '{"url":"x"}');
});

test('context use of an unknown context fails and leaves the global setting unchanged', async () => {
  const { home, keychain } = await withContexts('home-a');
  await hactl(['context', 'use', 'home-a'], { home, keychain });
  const result = await hactl(['context', 'use', 'nope'], { home, keychain });
  assert.match(result.stderr, /^context_not_found: /);
  assert.deepEqual(await readJson(join(folderOf(home), 'config.json')), { context: 'home-a' });
});

test('context delete removes the context, token and selection, printing the entry as it was', async () => {
  const { home, keychain } = await withContexts('home-a', 'home-b');
  keychain.tokens.set('home-a', 'token-a');
  await hactl(['context', 'use', 'home-a'], { home, keychain });
  const result = await hactl(['context', 'delete', 'home-a'], { home, keychain });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    name: 'home-a',
    mode: 'read-only',
    url: 'https://home-a.example',
    auth: 'token',
    active: { source: 'global', path: join(folderOf(home), 'config.json') }
  });
  assert.equal(keychain.tokens.has('home-a'), false);
  assert.deepEqual(
    ((await storedContexts(home)) as { name: string }[]).map((c) => c.name),
    ['home-b']
  );
  assert.deepEqual(await readJson(join(folderOf(home), 'config.json')), {});
});

test('context delete with an environment token deletes the stored token and prints the entry as it was', async () => {
  const { home, keychain } = await withContexts('home-b');
  keychain.tokens.set('home-b', 'stored');
  const result = await hactl(['context', 'delete', 'home-b'], {
    home,
    keychain,
    env: { HACTL_CONTEXT: 'home-b', HACTL_TOKEN: 'env-secret' }
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    name: 'home-b',
    mode: 'read-only',
    url: 'https://home-b.example',
    auth: 'env',
    active: { source: 'env' }
  });
  assert.equal(keychain.tokens.has('home-b'), false);
  assert.deepEqual(await storedContexts(home), []);
});

test('context delete of an unknown context fails with context_not_found listing the names', async () => {
  const { home, keychain } = await withContexts('home-a', 'home-b');
  const result = await hactl(['context', 'delete', 'nope'], { home, keychain });
  assert.match(result.stderr, /^context_not_found: /);
  assert.match(result.stderr, /home-a, home-b/);
});

test('context login stores the token from standard input and prints the entry', async () => {
  const { home, keychain, ha, fetch } = await setup({ name: 'home-b' });
  ha.token = 'abc.def';
  const result = await hactl(['context', 'login', 'home-b', '--token'], {
    home,
    ha,
    fetch,
    keychain,
    tokenInput: 'abc.def\n'
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(keychain.tokens.get('home-b'), 'abc.def');
  assert.equal((result.json() as { auth: string }).auth, 'token');
  assert.equal(result.stdout.includes('abc.def'), false);
});

test('context login stores in the keychain while the entry shows the env token', async () => {
  const { home, keychain, ha, fetch } = await setup({ name: 'home-b' });
  ha.token = 'abc.def';
  const result = await hactl(['context', 'login', 'home-b', '--token'], {
    home,
    ha,
    fetch,
    keychain,
    env: { HACTL_CONTEXT: 'home-b', HACTL_TOKEN: 'env-secret' },
    tokenInput: 'abc.def\n'
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(keychain.tokens.get('home-b'), 'abc.def');
  assert.equal((result.json() as { auth: string }).auth, 'env');
  assert.equal(result.stdout.includes('abc.def'), false);
});

test('context login rejects --token with a targeted usage_error', async () => {
  const { home, keychain } = await withContexts('home-b');
  const result = await hactl(['context', 'login', 'home-b', '--token=abc'], {
    home,
    keychain
  });
  assert.match(result.stderr, /^usage_error: --token takes no value/);
  assert.match(result.stderr, /standard input/);
  assert.equal(keychain.tokens.has('home-b'), false);
});

test('context login with empty input fails with usage_error and preserves the token', async () => {
  const { home, keychain, ha, fetch } = await setup({ name: 'home-b' });
  ha.token = 'abc.def';
  const result = await hactl(['context', 'login', 'home-b', '--token'], {
    home,
    ha,
    fetch,
    keychain,
    tokenInput: '\n'
  });
  assert.match(result.stderr, /^usage_error: /);
  assert.equal(keychain.tokens.get('home-b'), 'abc.def.ghi');
});

test('context login without a keychain fails with keychain_unavailable and writes no file', async () => {
  const { home } = await withContexts('home-b');
  const before = await readFile(join(folderOf(home), 'contexts.json'), 'utf8');
  const result = await hactl(['context', 'login', 'home-b', '--token'], {
    home,
    keychain: await noKeychain(),
    tokenInput: 'abc.def'
  });
  assert.match(result.stderr, /^keychain_unavailable: .*secret-tool/);
  assert.equal(await readFile(join(folderOf(home), 'contexts.json'), 'utf8'), before);
});

test('invalid project settings prevent context, keychain and global selection mutations', async () => {
  const { home, keychain } = await withContexts('home-a');
  const cwd = await tempDir();
  const settings = join(folderOf(home), 'config.json');
  await writeFile(settings, '{"context":"home-a"}');
  await writeFile(join(cwd, '.hactl.json'), '{"unknown":true}');
  const results = await Promise.all(
    [dockerB, ['context', 'login', 'home-a', '--token'], ['context', 'use', 'home-a']].map((args) =>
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

test('context use under an overriding project file prints no active and warns', async () => {
  const { home, keychain } = await withContexts('home-a', 'home-b');
  const proj = await tempDir();
  const projectPath = join(proj, '.hactl.json');
  await writeFile(projectPath, JSON.stringify({ context: 'home-b' }));
  const result = await hactl(['context', 'use', 'home-a'], { home, keychain, cwd: proj });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readJson(join(folderOf(home), 'config.json')), { context: 'home-a' });
  assert.ok(!('active' in (result.json() as object)));
  assert.match(result.stderr, /"home-b" stays active here because of .*\.hactl\.json/);
  assert.equal(await readFile(projectPath, 'utf8'), JSON.stringify({ context: 'home-b' }));
});

test('context list with an env token shows env for it, and unknown without a keychain', async () => {
  const { home } = await withContexts('home-a', 'home-b');
  const result = await hactl(['context', 'list'], {
    home,
    keychain: await noKeychain(),
    env: { HACTL_CONTEXT: 'home-b', HACTL_TOKEN: 'env-secret' }
  });
  assert.equal(result.exitCode, 0, result.stderr);
  const states = (result.json() as { name: string; auth: string }[]).map((e) => [e.name, e.auth]);
  assert.equal(result.stdout.includes('env-secret'), false);
  assert.deepEqual(states, [
    ['home-a', 'unknown'],
    ['home-b', 'env']
  ]);
});
