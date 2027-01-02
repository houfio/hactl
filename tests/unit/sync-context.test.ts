import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { tempDir } from '../temp-dir.ts';
import { setup as baseSetup } from './helpers.ts';

/** Two contexts with `home` selected globally, and an empty folder. */
async function setup() {
  const contexts = ['home', 'cabin'].map((name) => ({
    name,
    url: `https://${name}.example`,
    mode: 'read-write'
  }));
  const env = await baseSetup({ contexts });
  env.keychain.tokens.set('cabin', env.ha.token);
  const cwd = await tempDir();
  const sync = (args: readonly string[], context?: string) =>
    env.run(args, undefined, { cwd, ...(context && { env: { HACTL_CONTEXT: context } }) });
  const settings = async () =>
    JSON.parse(await readFile(join(cwd, '.hactl.json'), 'utf8')) as unknown;
  return { ...env, cwd, sync, settings };
}

const pull = ['sync', 'pull', 'area', 'kitchen'];

test('another context cannot touch a workspace, whatever the command or force', async () => {
  const { cwd, sync, ha, store } = await setup();
  assert.equal((await sync(pull)).exitCode, 0);
  // What the other instance looks like: none of the tracked items exist there.
  store.areas.length = 0;
  const connections = ha.urls.length;
  for (const args of [
    ['sync', 'pull'],
    ['sync', 'pull', '--force'],
    ['sync', 'pull', '--dry-run'],
    pull,
    ['sync', 'push', '--force'],
    ['sync', 'push', '--dry-run'],
    ['sync', 'status'],
    ['sync', 'status', '--unmanaged'],
    ['check', '--workspace']
  ]) {
    // eslint-disable-next-line no-await-in-loop -- Commands share one workspace.
    const result = await sync(args, 'cabin');
    assert.match(
      result.stderr,
      /^config_error: .*belongs to context "home".*HACTL_CONTEXT selects "cabin"/,
      args.join(' ')
    );
    assert.equal(result.stdout, '');
  }
  assert.equal(ha.urls.length, connections);
  assert.deepEqual(await readdir(join(cwd, 'areas')), ['kitchen.yaml']);
});

test('the first pull records the context it used, and only once it writes something', async () => {
  const { cwd, sync, settings } = await setup();
  await sync([...pull, '--dry-run'], 'cabin');
  await sync(['sync', 'pull', 'area', 'nope'], 'cabin');
  assert.deepEqual(await readdir(cwd), []);
  assert.equal((await sync(pull, 'cabin')).exitCode, 0);
  assert.deepEqual(await settings(), { context: 'cabin' });
  // The project now wins over the global selection.
  assert.equal((await sync(['sync', 'status'])).exitCode, 0);
  assert.match((await sync(['sync', 'status'], 'home')).stderr, /^config_error/);
});

test('the first pull adds the context to the project file that names the workspace', async () => {
  const { cwd, sync, settings } = await setup();
  await mkdir(join(cwd, 'ha'));
  await writeFile(join(cwd, '.hactl.json'), '{"workspace":"ha"}');
  assert.equal((await sync(pull)).exitCode, 0);
  assert.deepEqual(await settings(), { workspace: 'ha', context: 'home' });
  assert.deepEqual((await readdir(join(cwd, 'ha'))).sort(), ['areas', 'hactl-lock.json']);
});

test('a workspace that names no context is refused until one is chosen', async () => {
  const { cwd, sync, ha } = await setup();
  await mkdir(join(cwd, 'areas'));
  await writeFile(join(cwd, 'areas', 'kitchen.yaml'), 'name: Kitchen\n');
  const refused = async (...args: string[]) => {
    const result = await sync(args);
    assert.match(result.stderr, /^config_error: .*names no context/, args.join(' '));
    assert.match(result.stderr, /hactl context use <name> --project/);
  };
  await refused('sync', 'push');
  await refused('sync', 'status');
  await refused('check', '--workspace');
  await writeFile(join(cwd, 'hactl-lock.json'), '{"version":1,"items":{}}');
  await refused(...pull);
  await refused('sync', 'status', '--unmanaged');
  assert.deepEqual(ha.urls, []);

  assert.equal((await sync(['context', 'use', 'home', '--project'])).exitCode, 0);
  assert.equal((await sync(pull)).exitCode, 0);
});

test('selecting another context for the project cannot move a workspace', async () => {
  const { run, cwd, settings } = await setup();
  const [root, tools] = [join(cwd, 'ha'), join(cwd, 'tools')] as const;
  await Promise.all([mkdir(root), mkdir(tools)]);
  await writeFile(join(cwd, '.hactl.json'), '{"workspace":"ha"}');
  await run(pull, undefined, { cwd });
  const use = (folder: string, name: string) =>
    run(['context', 'use', name, '--project'], undefined, { cwd: folder });
  // In the workspace folder it would add a second project file that takes over.
  for (const folder of [cwd, root]) {
    // eslint-disable-next-line no-await-in-loop -- Each attempt must leave the settings alone.
    const result = await use(folder, 'cabin');
    assert.match(result.stderr, /^config_error: .*belongs to context "home"/);
    assert.ok(result.stderr.includes(`edit "context" in ${join(cwd, '.hactl.json')}`));
  }
  assert.deepEqual(await settings(), { workspace: 'ha', context: 'home' });
  assert.ok(!(await readdir(root)).includes('.hactl.json'));

  assert.equal((await use(cwd, 'home')).exitCode, 0);
  // Another folder of the project gets its own settings and leaves the workspace alone.
  assert.equal((await use(tools, 'cabin')).exitCode, 0);
  assert.equal((await run(['sync', 'status'], undefined, { cwd })).exitCode, 0);
});

test('unmanaged items can be listed before there is a workspace', async () => {
  const { cwd, sync } = await setup();
  const result = await sync(['sync', 'status', 'area', '--unmanaged']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readdir(cwd), []);
});

test('commands that only read local files work under any context', async () => {
  const { sync } = await setup();
  await sync(pull);
  for (const args of [
    ['related', 'area', 'kitchen', '--workspace'],
    ['sync', 'forget', 'area', 'kitchen']
  ])
    // eslint-disable-next-line no-await-in-loop -- Forget changes the workspace.
    assert.equal((await sync(args, 'cabin')).exitCode, 0, args.join(' '));
});
