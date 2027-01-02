import assert from 'node:assert/strict';
import { mkdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { type } from 'arktype';
import {
  ConfigError,
  ContextNotFoundError,
  NoContextError,
  TokenMissingError,
  UsageError
} from '../../src/core/errors.ts';
import { resolveActiveContext } from '../../src/local/active.ts';
import { contextDefinition, loadContexts } from '../../src/local/contexts.ts';
import { writeJsonFile } from '../../src/local/json-file.ts';
import type { Keychain } from '../../src/local/keychain/index.ts';
import { configFolder } from '../../src/local/paths.ts';
import {
  clearGlobalContext,
  findProjectFile,
  loadSelection,
  setGlobalContext
} from '../../src/local/settings.ts';
import { tempDir } from '../temp-dir.ts';
import { FakeFetch, FakeKeychain, hactl } from './helpers.ts';

test('config folder honors XDG_CONFIG_HOME, falling back to ~/.config when unset or empty', () => {
  assert.equal(configFolder({ XDG_CONFIG_HOME: '/tmp/x' }, '/home/me'), '/tmp/x/hactl');
  assert.equal(configFolder({}, '/home/me'), '/home/me/.config/hactl');
  assert.equal(configFolder({ XDG_CONFIG_HOME: '' }, '/home/me'), '/home/me/.config/hactl');
});

test('writeJsonFile creates the folder with 0700 and the file with 0600, atomically', async () => {
  const folder = join(await tempDir(), 'nested', 'hactl');
  const path = join(folder, 'contexts.json');
  await writeJsonFile(path, { a: 1 });
  assert.equal((await stat(folder)).mode & 0o777, 0o700);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.equal(await readFile(path, 'utf8'), '{\n  "a": 1\n}\n');
  await writeJsonFile(path, { a: 2 });
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { a: 2 });
  assert.equal((await stat(path)).mode & 0o777, 0o600);
});

const valid: readonly unknown[] = [
  { name: 'home-a', mode: 'read-only', url: 'https://ha.local:8123' },
  {
    name: 'a1',
    mode: 'read-only',
    url: 'https://ha.local',
    ssh: { target: 'root@x', install: 'haos' }
  },
  { name: 'proxy', mode: 'read-only', url: 'HTTPS://proxy.local/ha/' },
  {
    name: 'home-b',
    mode: 'read-only',
    url: 'https://ha.example.ts.net',
    ssh: { target: 'lex@server', install: 'docker', container: 'ha' }
  },
  { name: 'home-c', mode: 'read-only', url: 'https://ha.example.ts.net' }
];

const invalid: readonly (readonly [string, unknown])[] = [
  ['name with capitals', { name: 'Home_B', mode: 'read-only', url: 'https://x' }],
  ['name starting with a dash', { name: '-a', mode: 'read-only', url: 'https://x' }],
  ['bad url', { name: 'a', mode: 'read-only', url: 'nope' }],
  ['url without a scheme', { name: 'a', mode: 'read-only', url: 'localhost:8123' }],
  ['url that is not http', { name: 'a', mode: 'read-only', url: 'ftp://x' }],
  ['base URL with a query', { name: 'a', mode: 'read-only', url: 'https://x/ha?x=y' }],
  ['base URL with a fragment', { name: 'a', mode: 'read-only', url: 'https://x/ha#section' }],
  [
    'unknown install type',
    { name: 'a', mode: 'read-only', url: 'https://x', ssh: { target: 'host', install: 'k8s' } }
  ],
  [
    'docker without a container',
    { name: 'a', mode: 'read-only', url: 'https://x', ssh: { target: 'host', install: 'docker' } }
  ],
  [
    'container on haos',
    {
      name: 'a',
      mode: 'read-only',
      url: 'https://x',
      ssh: { target: 'host', install: 'haos', container: 'c' }
    }
  ],
  ['install as a string', { name: 'a', mode: 'read-only', url: 'https://x', install: 'haos' }],
  ['top-level configDir', { name: 'a', mode: 'read-only', url: 'https://x', configDir: '/c' }],
  ['top-level container', { name: 'a', mode: 'read-only', url: 'https://x', container: 'c' }],
  [
    'empty ssh',
    { name: 'a', mode: 'read-only', url: 'https://x', ssh: { target: '', install: 'haos' } }
  ],
  ['unknown field', { name: 'a', mode: 'read-only', url: 'https://x', extra: 1 }],
  ['missing url', { name: 'a', mode: 'read-only' }],
  ['removed allowlist field', { name: 'a', mode: 'read-only', url: 'https://x', components: ['x'] }]
];

test('the schema accepts valid contexts', () => {
  for (const fixture of valid) {
    assert.equal(contextDefinition(fixture) instanceof type.errors, false, JSON.stringify(fixture));
  }
});

test('the schema rejects invalid contexts', () => {
  for (const [label, fixture] of invalid) {
    assert.equal(contextDefinition(fixture) instanceof type.errors, true, label);
  }
});

test('a docker context without a container fails with config_error naming the file and container', async () => {
  const folder = await tempDir();
  const path = join(folder, 'contexts.json');
  await writeFile(
    path,
    JSON.stringify({
      contexts: [
        {
          name: 'a',
          mode: 'read-only',
          url: 'https://x',
          ssh: { target: 'host', install: 'docker' }
        }
      ]
    })
  );
  await assert.rejects(loadContexts(folder), (error: unknown) => {
    assert.ok(error instanceof ConfigError);
    assert.ok(error.message.includes(path));
    assert.match(error.message, /container/);
    return true;
  });
});

test('an invalid contexts.json fails with config_error naming file and field, and is left unchanged', async () => {
  const folder = await tempDir();
  const path = join(folder, 'contexts.json');
  const content = JSON.stringify({
    contexts: [{ name: 'a', mode: 'read-only', url: 'https://x', bogus: true }]
  });
  await writeFile(path, content);
  await assert.rejects(loadContexts(folder), (error: unknown) => {
    assert.ok(error instanceof ConfigError);
    assert.match(error.message, new RegExp(path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(error.message, /bogus/);
    return true;
  });
  assert.equal(await readFile(path, 'utf8'), content);
});

test('an invalid component domain fails with config_error naming file and components', async () => {
  const folder = await tempDir();
  const path = join(folder, 'contexts.json');
  await writeFile(
    path,
    JSON.stringify({
      contexts: [{ name: 'a', mode: 'read-only', url: 'https://x', components: ['../x'] }]
    })
  );
  await assert.rejects(loadContexts(folder), (error: unknown) => {
    assert.ok(error instanceof ConfigError);
    assert.ok(error.message.includes(path));
    assert.match(error.message, /components/);
    return true;
  });
});

test('a URL with credentials is rejected without repeating them', async () => {
  const home = await tempDir();
  const env = { XDG_CONFIG_HOME: home };
  await Promise.all(
    ['https://u:hunter2@b.example', 'u:hunter2@b.example'].map(async (url) => {
      const set = await hactl(['context', 'set', 'home-b', '--mode', 'read-only', '--url', url], {
        home,
        env
      });
      assert.match(set.stderr, /^usage_error: .*url/, url);
      assert.doesNotMatch(set.stderr, /hunter2/);
    })
  );
  assert.deepEqual(await loadContexts(join(home, 'hactl')), []);

  await writeJsonFile(join(home, 'hactl', 'contexts.json'), {
    contexts: [{ name: 'home-b', mode: 'read-only', url: 'https://u:hunter2@b.example' }]
  });
  const list = await hactl(['context', 'list'], { home, env });
  assert.match(list.stderr, /^config_error: .*contexts\.json.*url/);
  assert.doesNotMatch(list.stderr, /hunter2/);
});

/** A home with an optional global selection, and a project folder with an optional .hactl.json. */
async function layout(global: string | undefined, project: object | undefined) {
  const home = await tempDir();
  const proj = await tempDir();
  const folder = join(home, '.config', 'hactl');
  if (global !== undefined) {
    await setGlobalContext(folder, global);
  }
  if (project !== undefined) {
    await writeFile(join(proj, '.hactl.json'), JSON.stringify(project));
  }
  return { environment: { env: {}, cwd: proj, homedir: home }, folder, proj };
}

test('environment selection beats project selection, which beats global selection', async () => {
  const { environment, proj } = await layout('home-a', { context: 'home-b' });
  assert.deepEqual(await loadSelection({ ...environment, env: { HACTL_CONTEXT: 'home-c' } }), {
    name: 'home-c',
    source: 'env'
  });
  assert.deepEqual(await loadSelection(environment), {
    name: 'home-b',
    source: 'project',
    path: join(proj, '.hactl.json')
  });
});

test('the global selection applies when the project file selects nothing', async () => {
  const { environment, folder } = await layout('home-a', {});
  assert.deepEqual(await loadSelection(environment), {
    name: 'home-a',
    source: 'global',
    path: join(folder, 'config.json')
  });
});

test('workspace is project-only and does not choose a context', async () => {
  const { environment, proj, folder } = await layout('home-a', {
    context: 'outer',
    workspace: '.'
  });
  const cwd = join(proj, 'tools');
  await mkdir(cwd);
  await writeJsonFile(join(cwd, '.hactl.json'), { workspace: './config/ha' });
  assert.equal((await loadSelection({ ...environment, cwd }))?.name, 'home-a');
  await writeJsonFile(join(folder, 'config.json'), { workspace: 'ha' });
  await assert.rejects(loadSelection(environment), /config\.json.*workspace/);
});

test('invalid workspace syntax fails when project settings are read', async () => {
  await Promise.all(
    [
      null,
      1,
      '',
      '  ',
      '../ha',
      'ha/../other',
      '/tmp/ha',
      '~/ha',
      'C:\\ha',
      '..\\ha',
      'ha\0dir'
    ].map(async (workspace) => {
      const { environment } = await layout(undefined, { workspace });
      await assert.rejects(loadSelection(environment), /\.hactl\.json.*workspace/);
      assert.equal(
        (await loadSelection({ ...environment, env: { HACTL_CONTEXT: 'override' } }))?.name,
        'override'
      );
    })
  );
});

test('nothing is selected when no file selects a context', async () => {
  const { environment } = await layout(undefined, undefined);
  assert.equal(await loadSelection(environment), undefined);
});

test('an empty HACTL_CONTEXT counts as unset', async () => {
  const { environment } = await layout('home-a', undefined);
  const selection = await loadSelection({ ...environment, env: { HACTL_CONTEXT: '' } });
  assert.equal(selection?.name, 'home-a');
});

test('HACTL_CONTEXT selects without reading or validating either file', async () => {
  const { environment, proj, folder } = await layout('home-a', undefined);
  await writeFile(join(proj, '.hactl.json'), '{"url":"x"}');
  await writeFile(join(folder, 'config.json'), '{"url":"x"}');
  const selection = await loadSelection({ ...environment, env: { HACTL_CONTEXT: 'home-c' } });
  assert.deepEqual(selection, { name: 'home-c', source: 'env' });
});

test('clearing the global selection only removes it for the named context', async () => {
  const { environment, folder } = await layout('home-a', undefined);
  await clearGlobalContext(folder, 'home-b');
  assert.equal((await loadSelection(environment))?.name, 'home-a');
  await clearGlobalContext(folder, 'home-a');
  assert.equal(await loadSelection(environment), undefined);
});

test('the nearest .hactl.json is found from a parent folder', async () => {
  const root = await tempDir();
  await mkdir(join(root, 'a', 'b'), { recursive: true });
  await writeFile(join(root, '.hactl.json'), '{}');
  assert.equal(await findProjectFile(join(root, 'a', 'b')), join(root, '.hactl.json'));
});

test('only the nearest .hactl.json applies, with no stacking', async () => {
  const root = await tempDir();
  const home = await tempDir();
  await mkdir(join(root, 'sub'), { recursive: true });
  await writeFile(join(root, '.hactl.json'), JSON.stringify({ context: 'outer' }));
  await writeFile(join(root, 'sub', '.hactl.json'), '{}');
  assert.equal(await findProjectFile(join(root, 'sub')), join(root, 'sub', '.hactl.json'));
  assert.equal(await loadSelection({ env: {}, cwd: join(root, 'sub'), homedir: home }), undefined);
});

test('no .hactl.json anywhere up the tree', async () => {
  // The temp folder's parents are assumed not to contain a .hactl.json.
  assert.equal(await findProjectFile(await tempDir()), undefined);
});

test('project lookup stops before an ancestor with a broken path', async () => {
  const root = await tempDir();
  const sub = join(root, 'sub');
  const broken = join(root, '.hactl.json');
  await symlink('.hactl.json', broken);
  await mkdir(sub);
  await writeFile(join(sub, '.hactl.json'), '{}');
  assert.equal(await findProjectFile(sub), join(sub, '.hactl.json'));
  await assert.rejects(findProjectFile(root), (error: unknown) => {
    assert.ok(error instanceof ConfigError);
    assert.ok(error.message.includes(broken));
    return true;
  });
});

test('a settings read failure is a config_error naming the path', async () => {
  const { environment, folder } = await layout(undefined, {});
  const path = join(folder, 'config.json');
  await mkdir(path, { recursive: true });
  await assert.rejects(loadSelection(environment), (error: unknown) => {
    assert.ok(error instanceof ConfigError);
    assert.ok(error.message.includes(path));
    return true;
  });
});

test('a components key in .hactl.json fails with config_error naming file and key', async () => {
  const root = await tempDir();
  const path = join(root, '.hactl.json');
  await writeFile(path, JSON.stringify({ components: ['my_int'] }));
  await assert.rejects(
    loadSelection({ env: {}, cwd: root, homedir: await tempDir() }),
    (error: unknown) => {
      assert.ok(error instanceof ConfigError);
      assert.ok(error.message.includes(path));
      assert.match(error.message, /components/);
      return true;
    }
  );
});

test('an unknown key in .hactl.json fails with config_error naming file and key', async () => {
  const root = await tempDir();
  const path = join(root, '.hactl.json');
  await writeFile(path, JSON.stringify({ context: 'home-b', url: 'https://x' }));
  await assert.rejects(
    loadSelection({ env: {}, cwd: root, homedir: await tempDir() }),
    (error: unknown) => {
      assert.ok(error instanceof ConfigError);
      assert.ok(error.message.includes(path));
      assert.match(error.message, /url/);
      return true;
    }
  );
});

/** Any call fails, so a successful resolution proves the keychain was never touched. */
const forbiddenKeychain: Keychain = {
  get: () => Promise.reject(new Error('no keychain call expected')),
  set: () => Promise.reject(new Error('no keychain call expected')),
  delete: () => Promise.reject(new Error('no keychain call expected'))
};

/** A stub transport: resolution must fail before anything would be sent. */
class StubTransport {
  calls = 0;
  async send(): Promise<void> {
    this.calls += 1;
  }
}

async function activeSetup(context?: string) {
  const home = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, 'contexts.json'),
    JSON.stringify({
      contexts: [{ name: 'home-b', mode: 'read-only', url: 'https://ha.example' }]
    })
  );
  if (context !== undefined) {
    await writeFile(join(folder, 'config.json'), JSON.stringify({ context }));
  }
  return { home, keychain: new FakeKeychain(), transport: new StubTransport() };
}

async function useHa(
  environment: Omit<Parameters<typeof resolveActiveContext>[0], 'scrubToken' | 'fetch'>,
  transport: StubTransport
) {
  const active = await resolveActiveContext(
    {
      ...environment,
      fetch,
      scrubToken: () => {}
    },
    'read'
  );
  await transport.send();
  return active;
}

test('returns the resolved context and its token', async () => {
  const { home, keychain, transport } = await activeSetup('home-b');
  keychain.tokens.set('home-b', 'abc.def');
  const active = await useHa({ env: {}, cwd: home, homedir: home, keychain }, transport);
  assert.equal(active.context.name, 'home-b');
  assert.equal((await active.bearer()).reveal(), 'abc.def');
  assert.equal(transport.calls, 1);
});

test('no selection fails with no_context before any call', async () => {
  const { home, keychain, transport } = await activeSetup();
  await assert.rejects(
    useHa({ env: {}, cwd: home, homedir: home, keychain }, transport),
    NoContextError
  );
  assert.equal(transport.calls, 0);
});

test('an undefined selection from a project file fails with context_not_found naming the file', async () => {
  const { home, keychain, transport } = await activeSetup('home-b');
  const proj = await tempDir();
  await writeFile(join(proj, '.hactl.json'), JSON.stringify({ context: 'nope' }));
  await assert.rejects(
    useHa({ env: {}, cwd: proj, homedir: home, keychain }, transport),
    (error: unknown) => {
      assert.ok(error instanceof ContextNotFoundError);
      assert.ok(error.message.includes(join(proj, '.hactl.json')));
      return true;
    }
  );
  assert.equal(transport.calls, 0);
});

test('a missing token fails with token_missing naming context login and HACTL_TOKEN, before any call', async () => {
  const { home, keychain, transport } = await activeSetup('home-b');
  await assert.rejects(
    useHa({ env: {}, cwd: home, homedir: home, keychain }, transport),
    (error: unknown) => {
      assert.ok(error instanceof TokenMissingError);
      assert.match(error.hint ?? '', /hactl context login home-b/);
      assert.match(error.hint ?? '', /HACTL_TOKEN/);
      return true;
    }
  );
  assert.equal(transport.calls, 0);
});

test('an undefined selection from the environment fails with context_not_found naming HACTL_CONTEXT', async () => {
  const { home, keychain, transport } = await activeSetup();
  await assert.rejects(
    useHa({ env: { HACTL_CONTEXT: 'nope' }, cwd: home, homedir: home, keychain }, transport),
    (error: unknown) => {
      assert.ok(error instanceof ContextNotFoundError);
      assert.ok(error.message.includes('HACTL_CONTEXT'));
      return true;
    }
  );
  assert.equal(transport.calls, 0);
});

test('HACTL_TOKEN without HACTL_CONTEXT fails with usage_error before any load or call', async () => {
  const { home, transport } = await activeSetup('home-b');
  await assert.rejects(
    useHa(
      { env: { HACTL_TOKEN: 'x.y' }, cwd: home, homedir: home, keychain: forbiddenKeychain },
      transport
    ),
    (error: unknown) => {
      assert.ok(error instanceof UsageError);
      assert.match(error.message, /HACTL_TOKEN.*HACTL_CONTEXT/);
      return true;
    }
  );
  assert.equal(transport.calls, 0);
});

test('HACTL_TOKEN is the token of the context HACTL_CONTEXT names, without a keychain call', async () => {
  const { home, transport } = await activeSetup();
  const active = await useHa(
    {
      env: { HACTL_CONTEXT: 'home-b', HACTL_TOKEN: 'env-token\n' },
      cwd: home,
      homedir: home,
      keychain: forbiddenKeychain
    },
    transport
  );
  assert.equal(active.context.name, 'home-b');
  assert.equal(active.source, 'env');
  assert.equal((await active.bearer()).reveal(), 'env-token');
  assert.equal(transport.calls, 1);
});

test('the environment token wins over a stored one', async () => {
  const { home, keychain, transport } = await activeSetup();
  keychain.tokens.set('home-b', 'stored');
  const active = await useHa(
    {
      env: { HACTL_CONTEXT: 'home-b', HACTL_TOKEN: 'env-token' },
      cwd: home,
      homedir: home,
      keychain
    },
    transport
  );
  assert.equal((await active.bearer()).reveal(), 'env-token');
  assert.equal(active.source, 'env');
});

test('a context from the environment without HACTL_TOKEN uses the stored token', async () => {
  const { home, keychain, transport } = await activeSetup();
  keychain.tokens.set('home-b', 'stored');
  const active = await useHa(
    { env: { HACTL_CONTEXT: 'home-b' }, cwd: home, homedir: home, keychain },
    transport
  );
  assert.equal((await active.bearer()).reveal(), 'stored');
  assert.equal(active.source, 'token');
});

test('a command in a project folder sends the selected context token only to its url', async () => {
  const home = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, 'contexts.json'),
    JSON.stringify({
      contexts: [
        { name: 'home-a', mode: 'read-only', url: 'https://a.example' },
        { name: 'home-b', mode: 'read-only', url: 'https://b.example' }
      ]
    })
  );
  const keychain = new FakeKeychain();
  keychain.tokens.set('home-b', 'b-token');
  const project = await tempDir();
  await writeFile(join(project, '.hactl.json'), JSON.stringify({ context: 'home-b' }));
  const fetch = new FakeFetch();
  await hactl(['check'], { home, cwd: project, keychain, fetch });
  assert.equal(fetch.requests[0]?.url.startsWith('https://b.example/'), true);
  assert.deepEqual(fetch.requests[0]?.init?.headers, { Authorization: 'Bearer b-token' });
});
