import assert from 'node:assert/strict';
import { readFile, stat, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { type } from 'arktype';
import { contextDefinition, loadContexts } from '../src/contexts.ts';
import { ConfigError } from '../src/errors.ts';
import { writeJsonFile } from '../src/json-file.ts';
import { configFolder } from '../src/paths.ts';
import { hactl, tempDir } from './helpers.ts';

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

const haos = { type: 'haos' };
const docker = { type: 'docker', container: 'ha' };

const valid: readonly unknown[] = [
  { name: 'home-a', url: 'https://ha.local:8123', install: haos },
  { name: 'a1', url: 'https://ha.local', install: haos, ssh: 'root@x' },
  { name: 'proxy', url: 'HTTPS://proxy.local/ha/', install: haos },
  { name: 'home-b', url: 'https://ha.example.ts.net', install: docker, ssh: 'lex@server' },
  { name: 'home-c', url: 'https://ha.example.ts.net', install: docker },
  { name: 'comps', url: 'https://x', install: haos, components: ['my_int', 'other2'] },
  { name: 'empty', url: 'https://x', install: haos, components: [] }
];

const invalid: readonly (readonly [string, unknown])[] = [
  ['name with capitals', { name: 'Home_B', url: 'https://x', install: haos }],
  ['name starting with a dash', { name: '-a', url: 'https://x', install: haos }],
  ['bad url', { name: 'a', url: 'nope', install: haos }],
  ['url without a scheme', { name: 'a', url: 'localhost:8123', install: haos }],
  ['url that is not http', { name: 'a', url: 'ftp://x', install: haos }],
  ['base URL with a query', { name: 'a', url: 'https://x/ha?x=y', install: haos }],
  ['base URL with a fragment', { name: 'a', url: 'https://x/ha#section', install: haos }],
  ['unknown install type', { name: 'a', url: 'https://x', install: { type: 'k8s' } }],
  ['docker without a container', { name: 'a', url: 'https://x', install: { type: 'docker' } }],
  ['container on haos', { name: 'a', url: 'https://x', install: { type: 'haos', container: 'c' } }],
  ['install as a string', { name: 'a', url: 'https://x', install: 'haos' }],
  ['top-level configDir', { name: 'a', url: 'https://x', install: haos, configDir: '/c' }],
  ['top-level container', { name: 'a', url: 'https://x', install: docker, container: 'c' }],
  ['empty ssh', { name: 'a', url: 'https://x', install: haos, ssh: '' }],
  ['unknown field', { name: 'a', url: 'https://x', install: haos, extra: 1 }],
  ['missing url', { name: 'a', install: haos }],
  [
    'component domain with a path',
    { name: 'a', url: 'https://x', install: haos, components: ['../x'] }
  ],
  [
    'component domain with capitals',
    { name: 'a', url: 'https://x', install: haos, components: ['My_int'] }
  ],
  [
    'component domain with a dash',
    { name: 'a', url: 'https://x', install: haos, components: ['my-int'] }
  ],
  [
    'duplicate component domains',
    { name: 'a', url: 'https://x', install: haos, components: ['x', 'x'] }
  ],
  ['components not an array', { name: 'a', url: 'https://x', install: haos, components: 'my_int' }],
  ['components not strings', { name: 'a', url: 'https://x', install: haos, components: [1] }]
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
    JSON.stringify({ contexts: [{ name: 'a', url: 'https://x', install: { type: 'docker' } }] })
  );
  await assert.rejects(loadContexts(folder), (error: unknown) => {
    assert.ok(error instanceof ConfigError);
    assert.ok(error.message.includes(path));
    assert.match(error.message, /container/);
    return true;
  });
});

test('a missing contexts.json means no contexts', async () => {
  assert.deepEqual(await loadContexts(await tempDir()), []);
});

test('an invalid contexts.json fails with config_error naming file and field, and is left unchanged', async () => {
  const folder = await tempDir();
  const path = join(folder, 'contexts.json');
  const content = JSON.stringify({
    contexts: [{ name: 'a', url: 'https://x', install: { type: 'haos' }, bogus: true }]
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

test('contexts.json that is not JSON fails with config_error', async () => {
  const folder = await tempDir();
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'contexts.json'), '{nope');
  await assert.rejects(loadContexts(folder), ConfigError);
});

test('an invalid component domain fails with config_error naming file and components', async () => {
  const folder = await tempDir();
  const path = join(folder, 'contexts.json');
  await writeFile(
    path,
    JSON.stringify({
      contexts: [{ name: 'a', url: 'https://x', install: { type: 'haos' }, components: ['../x'] }]
    })
  );
  await assert.rejects(loadContexts(folder), (error: unknown) => {
    assert.ok(error instanceof ConfigError);
    assert.ok(error.message.includes(path));
    assert.match(error.message, /components/);
    return true;
  });
});

test('duplicate context names fail with config_error', async () => {
  const folder = await tempDir();
  const context = { name: 'a', url: 'https://x', install: { type: 'haos' } };
  await writeFile(join(folder, 'contexts.json'), JSON.stringify({ contexts: [context, context] }));
  await assert.rejects(loadContexts(folder), /more than once/);
});

test('a URL with credentials is rejected without repeating them', async () => {
  const home = await tempDir();
  const env = { XDG_CONFIG_HOME: home };
  await Promise.all(
    ['https://u:hunter2@b.example', 'u:hunter2@b.example'].map(async (url) => {
      const set = await hactl(['ctx', 'set', 'home-b', '--url', url, '--install', 'haos'], {
        home,
        env
      });
      assert.match(set.stderr, /^usage_error: .*url/, url);
      assert.doesNotMatch(set.stderr, /hunter2/);
    })
  );
  assert.deepEqual(await loadContexts(join(home, 'hactl')), []);

  await writeJsonFile(join(home, 'hactl', 'contexts.json'), {
    contexts: [{ name: 'home-b', url: 'https://u:hunter2@b.example', install: haos }]
  });
  const list = await hactl(['ctx', 'list'], { home, env });
  assert.match(list.stderr, /^config_error: .*contexts\.json.*url/);
  assert.doesNotMatch(list.stderr, /hunter2/);
});
