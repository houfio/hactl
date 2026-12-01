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

test('config view inside a project shows value, source and path', async () => {
  const root = await tempDir();
  await writeFile(join(root, '.hactl.json'), JSON.stringify({ context: 'home-b' }));
  const result = await hactl(['config', 'view'], { home: await tempDir(), cwd: root });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.json(), {
    context: { value: 'home-b', source: 'project', path: join(root, '.hactl.json') }
  });
});

test('config view shows an unset context with source default', async () => {
  const result = await hactl(['config', 'view'], { home: await tempDir() });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.json(), { context: { value: null, source: 'default' } });
});

test('--context selects for one command only and changes no file', async () => {
  const home = await tempDir();
  await mkdir(join(home, '.config', 'hactl'), { recursive: true });
  const globalPath = join(home, '.config', 'hactl', 'config.json');
  await writeFile(globalPath, JSON.stringify({ context: 'home-a' }));
  const withFlag = await hactl(['config', 'view', '--context', 'home-b'], { home });
  assert.deepEqual(withFlag.json(), { context: { value: 'home-b', source: 'flag' } });
  assert.equal(await readFile(globalPath, 'utf8'), JSON.stringify({ context: 'home-a' }));
  const without = await hactl(['config', 'view'], { home });
  assert.deepEqual(without.json(), {
    context: { value: 'home-a', source: 'global', path: globalPath }
  });
});
