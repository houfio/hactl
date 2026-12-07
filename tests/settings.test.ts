import assert from 'node:assert/strict';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { type } from 'arktype';
import { ConfigError } from '../src/errors.ts';
import {
  clearGlobalContext,
  findProjectFile,
  loadSelection,
  setGlobalContext,
  settingsSchema
} from '../src/settings.ts';
import { tempDir } from './helpers.ts';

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
