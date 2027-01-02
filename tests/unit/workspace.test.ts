import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, rename, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { withWorkspace } from '../../src/sync/guard.ts';
import { tempDir } from '../temp-dir.ts';
import { jsonResponse } from './fake-ha.ts';
import { remoteComponent, setup } from './helpers.ts';

const project = (cwd: string, workspace?: string) =>
  writeFile(join(cwd, '.hactl.json'), JSON.stringify({ workspace }));

async function layout() {
  const repo = await tempDir();
  const root = join(repo, 'ha');
  const sibling = join(repo, 'tools');
  await Promise.all([mkdir(root), mkdir(sibling), project(repo, 'ha')]);
  const env = await setup({ ssh: { target: 'test@host', install: 'docker', container: 'ha' } });
  const sync = (cwd: string, ...args: string[]) => env.run(['sync', ...args], undefined, { cwd });
  return { ...env, repo, root, sibling, sync };
}

test('one lock and guard across callers, including offline forget', async () => {
  const { repo, root, sibling, sync, keychain, ha } = await layout();
  const pulled = await sync(repo, 'pull', 'area', 'kitchen');
  assert.equal(pulled.exitCode, 0, pulled.stderr);
  assert.deepEqual(pulled.json(), [
    { kind: 'area', id: 'kitchen', operation: 'create', remote: 'added' }
  ]);
  assert.deepEqual((await sync(sibling, 'status', '--all')).json(), [
    { kind: 'area', id: 'kitchen' }
  ]);
  assert.deepEqual((await sync(root, 'push', '--dry-run')).json(), []);
  await withWorkspace(repo, { readOnly: false }, async () => {
    assert.match((await sync(sibling, 'status')).stderr, /^conflict: workspace busy/);
  });
  keychain.tokens.clear();
  const calls = ha.urls.length;
  const result = await sync(sibling, 'forget', 'area', 'kitchen');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [{ kind: 'area', id: 'kitchen', operation: 'forget' }]);
  assert.equal(ha.urls.length, calls);
  assert.deepEqual(await readdir(join(root, 'areas')), []);
  assert.deepEqual(JSON.parse(await readFile(join(root, 'hactl-lock.json'), 'utf8')), {
    version: 1,
    items: {}
  });
  assert.deepEqual(await readdir(sibling), []);
});

test('singletons and component trees use the same configured root', async () => {
  const { repo, root, sibling, sync, ssh, ha } = await layout();
  ha.results['energy/get_prefs'] = {
    energy_sources: [],
    device_consumption: [],
    device_consumption_water: [],
    device_consumption_gas: []
  };
  const live = remoteComponent({ 'a.py': 'alpha' });
  ssh.respond = () => ({ code: 0, stdout: live.manifestOut });
  ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  const energy = await sync(repo, 'pull', 'energy');
  assert.equal(energy.exitCode, 0, energy.stderr);
  const component = await sync(sibling, 'pull', 'component', 'demo');
  assert.equal(component.exitCode, 0, component.stderr);
  assert.equal(await readFile(join(root, 'custom_components', 'demo', 'a.py'), 'utf8'), 'alpha');
  assert.ok((await readdir(root)).includes('energy.yaml'));
  assert.deepEqual((await readdir(repo)).sort(), ['.hactl.json', 'ha', 'tools']);
});

test('switching to an empty root never borrows a lock, even with force', async () => {
  const { repo, root, sibling, sync, ha } = await layout();
  assert.equal((await sync(repo, 'pull', 'area', 'kitchen')).exitCode, 0);
  const lock = join(root, 'hactl-lock.json');
  const before = await readFile(lock);
  const calls = ha.urls.length;
  await project(repo, 'tools');
  assert.match((await sync(root, 'push', '--force')).stderr, /^config_error:/);
  assert.equal(ha.urls.length, calls);
  assert.deepEqual(await readFile(lock), before);
  assert.deepEqual(await readdir(sibling), []);
});

test('a swapped root blocks checkpoints even if the guard is still reachable', async () => {
  const { repo, root } = await layout();
  const moved = join(repo, 'moved');
  await assert.rejects(
    withWorkspace(repo, { readOnly: false }, async (w) => {
      await rename(root, moved);
      await symlink(moved, root);
      await w.save({});
    }),
    { code: 'conflict' }
  );
  assert.deepEqual(await readdir(moved), ['.hactl-sync.guard']);
});

test('only a targeted pull initializes missing directories, never a preview or failed read', async () => {
  const { repo, sibling, sync, ha } = await layout();
  await project(repo, './config/new');
  const before = await readdir(repo);
  await Promise.all(
    [['status'], ['pull'], ['push', '--force'], ['forget', 'area', 'kitchen', '--dry-run']].map(
      async (args) => {
        const result = await sync(sibling, ...args);
        assert.match(result.stderr, /^config_error: .*does not exist/);
        assert.match(result.stderr, /hactl sync pull/);
      }
    )
  );
  assert.deepEqual(ha.urls, []);
  const pull = ['pull', 'area', 'kitchen'];
  assert.deepEqual((await sync(sibling, ...pull, '--dry-run')).json(), [
    { kind: 'area', id: 'kitchen', operation: 'create', remote: 'added' }
  ]);
  assert.deepEqual(await readdir(repo), before);
  assert.match((await sync(repo, 'pull', 'area', 'nope')).stderr, /^not_found:/);
  assert.deepEqual(await readdir(repo), before);
  const result = await sync(sibling, ...pull);
  assert.equal(result.exitCode, 0, result.stderr);
  const root = join(repo, 'config', 'new');
  assert.deepEqual((await readdir(root)).sort(), ['areas', 'hactl-lock.json']);
  assert.equal(JSON.parse(await readFile(join(root, 'hactl-lock.json'), 'utf8')).version, 1);
});

test('explicit input files are relative to the caller even without a workspace directory', async () => {
  const { repo, sibling, run, fetch } = await layout();
  await project(repo, 'missing');
  await writeFile(join(sibling, 'input.yaml'), 'name: Example\n');
  const fromCaller = (...args: string[]) =>
    run([...args, '--file', 'input.yaml'], undefined, { cwd: sibling });
  const apply = await fromCaller('apply', 'area', 'example', '--dry-run');
  assert.equal(apply.exitCode, 0, apply.stderr);
  fetch.respond = ({ url }) =>
    jsonResponse(
      url.endsWith('handlers')
        ? ['custom']
        : {
            type: 'form',
            flow_id: 'abc',
            handler: 'custom',
            step_id: 'init',
            data_schema: [{ type: 'string', name: 'name' }]
          }
    );
  const flow = await fromCaller('flow', 'submit', 'config:abc');
  assert.equal(flow.exitCode, 0, flow.stderr);
  assert.equal(fetch.requests.at(-1)?.init?.body, '{"name":"Example"}');
  assert.ok(!(await readdir(repo)).includes('missing'));
});

test('concurrent first pulls cannot overwrite existing checkpoints', async () => {
  const { repo, sibling, sync } = await layout();
  await project(repo, 'new/ha');
  const results = await Promise.all([
    sync(repo, 'pull', 'area', 'kitchen'),
    sync(sibling, 'pull', 'area', 'hall')
  ]);
  const successes = results.filter((r) => !r.exitCode);
  assert.ok(successes.length > 0);
  for (const result of results) if (result.exitCode) assert.match(result.stderr, /^conflict:/);
  const root = join(repo, 'new', 'ha');
  const ids = successes.map((r) => JSON.parse(r.stdout)[0].id).sort();
  const lock = JSON.parse(await readFile(join(root, 'hactl-lock.json'), 'utf8'));
  assert.deepEqual(Object.keys(lock.items.area).sort(), ids);
  assert.deepEqual(
    (await readdir(join(root, 'areas'))).sort(),
    ids.map((id) => `${id}.yaml`)
  );
});

test('only explicit workspace paths anchor sync to the nearest project', async () => {
  const repo = await tempDir();
  const tools = join(repo, 'tools');
  const ha = join(repo, 'config', 'ha');
  await mkdir(tools);
  await mkdir(ha, { recursive: true });
  const root = () => withWorkspace(tools, { readOnly: true }, async (w) => w.root);
  await project(repo);
  assert.equal(await root(), tools);
  await project(repo, '.');
  assert.equal(await root(), repo);
  await project(repo, './config/ha');
  assert.equal(await root(), ha);
  await project(tools);
  assert.equal(await root(), tools);
});

test('a context override does not bypass workspace validation, even on forced first pull', async () => {
  const { run, ha, fetch } = await setup();
  const outside = await tempDir();
  await Promise.all(
    ['../ha', '/absolute', '~/ha', 'file', 'link', 'link/nested', 'dir/link'].map(
      async (workspace) => {
        const cwd = await tempDir();
        await mkdir(join(cwd, 'dir'));
        await symlink(outside, join(cwd, 'link'));
        await symlink(outside, join(cwd, 'dir', 'link'));
        await writeFile(join(cwd, 'file'), '');
        await project(cwd, workspace);
        const before = await readdir(cwd);
        const result = await run(['sync', 'pull', 'area', 'kitchen', '--force'], undefined, {
          cwd,
          env: { HACTL_CONTEXT: 'home' }
        });
        assert.match(result.stderr, /^config_error: .*workspace/i);
        assert.deepEqual(await readdir(cwd), before);
      }
    )
  );
  assert.deepEqual(await readdir(outside), []);
  assert.deepEqual(ha.urls, []);
  assert.deepEqual(fetch.requests, []);
});
