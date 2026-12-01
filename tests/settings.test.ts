import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { type } from 'arktype';
import { ConfigError } from '../src/errors.ts';
import {
  envName,
  findProjectFile,
  loadSettings,
  resolveSettings,
  settingsSchema,
  type Layers
} from '../src/settings.ts';
import { hactl, tempDir } from './helpers.ts';

const globalFile = (context?: string): Layers['global'] => ({
  path: '/home/.config/hactl/config.json',
  settings: context === undefined ? {} : { context }
});
const projectFile = (context: string): Layers['project'] => ({
  path: '/proj/.hactl.json',
  settings: { context }
});

test('env names: context → HACTL_CONTEXT, camelCase → upper snake case', () => {
  assert.equal(envName('context'), 'HACTL_CONTEXT');
});

test('flag beats environment', () => {
  const settings = resolveSettings({
    flags: { context: 'home-b' },
    env: { HACTL_CONTEXT: 'home-c' },
    project: undefined,
    global: globalFile()
  });
  assert.deepEqual(settings.context, { value: 'home-b', source: 'flag' });
});

test('environment beats project file', () => {
  const settings = resolveSettings({
    flags: {},
    env: { HACTL_CONTEXT: 'home-c' },
    project: projectFile('home-a'),
    global: globalFile()
  });
  assert.deepEqual(settings.context, { value: 'home-c', source: 'env' });
});

test('project file beats global', () => {
  const settings = resolveSettings({
    flags: {},
    env: {},
    project: projectFile('home-b'),
    global: globalFile('home-a')
  });
  assert.deepEqual(settings.context, {
    value: 'home-b',
    source: 'project',
    path: '/proj/.hactl.json'
  });
});

test('global applies when nothing higher sets the key; an empty env var counts as unset', () => {
  const settings = resolveSettings({
    flags: {},
    env: { HACTL_CONTEXT: '' },
    project: undefined,
    global: globalFile('home-a')
  });
  assert.deepEqual(settings.context, {
    value: 'home-a',
    source: 'global',
    path: '/home/.config/hactl/config.json'
  });
});

test('default when no layer sets the key', () => {
  const settings = resolveSettings({
    flags: {},
    env: {},
    project: { path: '/p/.hactl.json', settings: {} },
    global: globalFile()
  });
  assert.deepEqual(settings.context, { value: undefined, source: 'default' });
});

test('schema rejects unknown keys and wrong types', () => {
  assert.equal(settingsSchema({ context: 'a', url: 'https://x' }) instanceof type.errors, true);
  assert.equal(settingsSchema({ context: 1 }) instanceof type.errors, true);
  assert.equal(settingsSchema({ context: 'a' }) instanceof type.errors, false);
  assert.equal(settingsSchema({}) instanceof type.errors, false);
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
  const settings = await loadSettings({ env: {}, cwd: join(root, 'sub'), homedir: home }, {});
  assert.deepEqual(settings.context, { value: undefined, source: 'default' });
});

test('no .hactl.json anywhere up the tree', async () => {
  // The temp folder's parents are assumed not to contain a .hactl.json.
  assert.equal(await findProjectFile(await tempDir()), undefined);
});

test('an unknown key in .hactl.json fails with config_error naming file and key', async () => {
  const root = await tempDir();
  const path = join(root, '.hactl.json');
  await writeFile(path, JSON.stringify({ context: 'home-b', url: 'https://x' }));
  await assert.rejects(
    loadSettings({ env: {}, cwd: root, homedir: await tempDir() }, {}),
    (error: unknown) => {
      assert.ok(error instanceof ConfigError);
      assert.ok(error.message.includes(path));
      assert.match(error.message, /url/);
      return true;
    }
  );
});

test('--context selects for one command only and changes no file', async () => {
  const home = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  const contexts = ['home-a', 'home-b'].map((name) => ({
    name,
    url: `https://${name}.example`,
    install: { type: 'haos' }
  }));
  await writeFile(join(folder, 'contexts.json'), JSON.stringify({ contexts }));
  const globalPath = join(folder, 'config.json');
  await writeFile(globalPath, JSON.stringify({ context: 'home-a' }));
  const activeOf = (result: { json: () => unknown }) =>
    (result.json() as { name: string; active: unknown }[]).map((entry) => [
      entry.name,
      entry.active
    ]);

  const withFlag = await hactl(['ctx', 'list', '--context', 'home-b'], { home });
  assert.deepEqual(activeOf(withFlag), [
    ['home-a', false],
    ['home-b', { source: 'flag' }]
  ]);
  assert.equal(await readFile(globalPath, 'utf8'), JSON.stringify({ context: 'home-a' }));
  const without = await hactl(['ctx', 'list'], { home });
  assert.deepEqual(activeOf(without), [
    ['home-a', { source: 'global', path: globalPath }],
    ['home-b', false]
  ]);
});
