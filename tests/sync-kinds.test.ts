import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { manifestHash } from '../src/components.ts';
import { tarBytes } from '../src/tar.ts';
import { FakeHa, FakeKeychain, FakeSsh, haFixtures, hactl, tempDir } from './helpers.ts';

const fixtures = await haFixtures();
const url = 'https://ha.example';
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

const tree = (files: Record<string, string>) => {
  const manifest = files
    ? manifestHash(
        Object.entries(files).map(([path, content]) => ({
          path,
          size: Buffer.byteLength(content),
          sha256: sha(content)
        }))
      )
    : '';
  return {
    stdout: `root /config\n${Object.entries(files)
      .map(([path, content]) => `${sha(content)} ${Buffer.byteLength(content)} ${path}`)
      .join('\n')}\n`,
    hash: manifest,
    archive: tarBytes(
      Object.entries(files).map(([path, content]) => ({
        path,
        bytes: Buffer.from(content)
      }))
    )
  };
};

async function setup(options?: {
  readonly ssh?: string;
  readonly container?: boolean;
  readonly components?: string[];
}) {
  const home = await tempDir();
  const cwd = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  const contexts = (patch?: { ssh?: string; container?: boolean }) =>
    writeFile(
      join(folder, 'contexts.json'),
      JSON.stringify({
        contexts: [
          {
            name: 'home',
            url,
            install:
              patch?.container === true || options?.container === true
                ? { type: 'docker', container: 'ha' }
                : { type: 'haos' },
            ssh: patch?.ssh ?? options?.ssh ?? 'root@ha',
            components: patch?.container === false ? [] : (options?.components ?? ['my_comp'])
          }
        ]
      })
    );
  await contexts();
  await writeFile(join(folder, 'config.json'), '{"context":"home"}');
  const state = await tempDir();
  const privateRoot = join(state, 'hactl', 'sync');
  const keychain = new FakeKeychain();
  const ha = new FakeHa();
  ha.results = { ...fixtures };
  keychain.tokens.set('home', ha.token);
  const ssh = new FakeSsh();
  const run = (args: readonly string[]) =>
    hactl(['sync', ...args], {
      home,
      cwd,
      keychain,
      ha,
      ssh,
      env: { XDG_STATE_HOME: state }
    });
  const manifest = (...resources: unknown[]) =>
    writeFile(join(cwd, 'hactl-sync.json'), JSON.stringify({ version: 1, resources }));
  const dashboards = (list: { url_path: string; mode?: 'storage' | 'yaml' }[]) => {
    ha.results['lovelace/dashboards/list'] = list.map((item) => ({
      url_path: item.url_path,
      mode: item.mode ?? 'storage'
    }));
  };
  const bodies = new Map<string, unknown>();
  ha.onCommand = (command, message) => {
    if (command === 'lovelace/config') {
      const body = bodies.get(String(message?.['url_path']));
      if (body === undefined) {
        ha.failures['lovelace/config'] = { code: 'config_not_found', message: 'No config found.' };
      } else {
        delete ha.failures['lovelace/config'];
        ha.results['lovelace/config'] = body;
      }
    }
    if (command === 'lovelace/config/save') {
      bodies.set(String(message?.['url_path']), message?.['config']);
    }
  };
  ha.results['get_config'] = { state: 'RUNNING', recovery_mode: false };
  ha.results['lovelace/config/save'] = null;
  const enroll = () => run(['enroll', 'home', url + '/']);
  const plan = async () => {
    const result = await run(['plan']);
    assert.equal(result.exitCode, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const apply = (id: string) => run(['apply', id, '--approve', id]);
  const inspect = async (id: string) => JSON.parse((await run(['journal', id])).stdout);
  return {
    cwd,
    home,
    privateRoot,
    keychain,
    ha,
    ssh,
    run,
    manifest,
    dashboards,
    bodies,
    contexts,
    enroll,
    plan,
    apply,
    inspect
  };
}

test('adopt exports a listed storage dashboard as YAML', async () => {
  const f = await setup();
  f.dashboards([{ url_path: 'main' }]);
  f.bodies.set('main', { views: [{ title: 'Home' }] });
  await f.manifest();
  const result = await f.enroll();
  assert.equal(result.exitCode, 0, result.stderr);
  const adopt = await f.run(['adopt', 'dashboard', 'main']);
  assert.equal(adopt.exitCode, 0, adopt.stderr);
  const out = JSON.parse(adopt.stdout);
  assert.equal(out.kind, 'dashboard');
  assert.equal(out.file, 'dashboard-main.yaml');
  const written = await readFile(join(f.cwd, 'dashboard-main.yaml'), 'utf8');
  assert.match(written, /title: Home/);
  const manifest = JSON.parse(await readFile(join(f.cwd, 'hactl-sync.json'), 'utf8'));
  assert.deepEqual(manifest.resources, [
    { kind: 'dashboard', id: 'main', file: 'dashboard-main.yaml' }
  ]);
});

test('adopting a dashboard with token-bearing content is refused', async () => {
  const f = await setup();
  f.dashboards([{ url_path: 'main' }]);
  f.bodies.set('main', { token: 'abc.def.ghi' });
  await f.manifest();
  await f.enroll();
  const adopt = await f.run(['adopt', 'dashboard', 'main']);
  assert.notEqual(adopt.exitCode, 0);
  assert.match(adopt.stderr, /shared redaction would prevent a deployable export/);
  await assert.rejects(stat(join(f.cwd, 'dashboard-main.yaml')));
});

test('unlisted, yaml-mode and recovery dashboards are unavailable', async () => {
  const f = await setup();
  f.dashboards([{ url_path: 'yml', mode: 'yaml' }]);
  await f.manifest(
    { kind: 'dashboard', id: 'gone', file: 'gone.yaml' },
    { kind: 'dashboard', id: 'yml', file: 'yml.yaml' }
  );
  await writeFile(join(f.cwd, 'gone.yaml'), 'views: []\n');
  await writeFile(join(f.cwd, 'yml.yaml'), 'views: []\n');
  await f.enroll();
  const plan = await f.plan();
  const outcomes = plan.outcomes.map(
    (item: { readonly id: string; readonly outcome: string }) => `${item.id}:${item.outcome}`
  );
  assert.deepEqual(outcomes, ['gone:unavailable', 'yml:unavailable']);
  f.ha.results['get_config'] = { recovery_mode: true };
  const adopt = await f.run(['adopt', 'dashboard', 'main']);
  assert.match(adopt.stderr, /recovery mode/);
});

test('dashboard local-only plan and verified apply', async () => {
  const f = await setup();
  f.dashboards([{ url_path: 'main' }]);
  f.bodies.set('main', { views: [{ title: 'Old' }] });
  await f.manifest();
  await f.enroll();
  await f.run(['adopt', 'dashboard', 'main']);
  await writeFile(join(f.cwd, 'dashboard-main.yaml'), 'views:\n  - title: New\n');
  const plan = await f.plan();
  const item = plan.outcomes[0];
  assert.equal(item.outcome, 'local-only');
  assert.equal(item.operation, 'update');
  const applied = await f.apply(plan.planId);
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.equal(JSON.parse(applied.stdout).restartRequired, false);
  assert.equal((f.bodies.get('main') as { views: { title: string }[] }).views[0]?.title, 'New');
  const journal = await f.inspect(JSON.parse(applied.stdout).journalId);
  assert.equal(journal.operations[0].outcome, 'verified');
});

test('comment-only dashboard edits do not drift; moved cards do', async () => {
  const f = await setup();
  f.dashboards([{ url_path: 'main' }]);
  f.bodies.set('main', { b: 1, a: [{ x: 1 }, { x: 2 }] });
  await f.manifest();
  await f.enroll();
  await f.run(['adopt', 'dashboard', 'main']);
  await writeFile(join(f.cwd, 'dashboard-main.yaml'), '# comment\na:\n  - x: 1\n  - x: 2\nb: 1\n');
  let plan = await f.plan();
  assert.equal(plan.outcomes[0].outcome, 'unchanged');
  await writeFile(join(f.cwd, 'dashboard-main.yaml'), 'a:\n  - x: 2\n  - x: 1\nb: 1\n');
  plan = await f.plan();
  assert.equal(plan.outcomes[0].outcome, 'local-only');
});

test('a listed dashboard without a body counts as absent and create verifies', async () => {
  const f = await setup();
  f.dashboards([{ url_path: 'main' }]);
  await f.manifest();
  await f.enroll();
  await f
    .run(['adopt', 'dashboard', 'main'])
    .then((result) => assert.match(result.stderr, /no live dashboard/));
  await f.manifest({ kind: 'dashboard', id: 'main', file: 'dash.yaml' });
  await writeFile(join(f.cwd, 'dash.yaml'), 'views: []\n');
  const plan = await f.plan();
  assert.equal(plan.outcomes[0].operation, 'create');
  const applied = await f.apply(plan.planId);
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.deepEqual(f.bodies.get('main'), { views: [] });
});

test('dashboard pull replaces the local body but never imports a deletion', async () => {
  const f = await setup();
  f.dashboards([{ url_path: 'main' }]);
  f.bodies.set('main', { views: [{ title: 'Old' }] });
  await f.manifest();
  await f.enroll();
  await f.run(['adopt', 'dashboard', 'main']);
  f.bodies.set('main', { views: [{ title: 'Newer' }] });
  let pull = await f.run(['pull', 'dashboard', 'main']);
  assert.equal(pull.exitCode, 0, pull.stderr);
  assert.match(await readFile(join(f.cwd, 'dashboard-main.yaml'), 'utf8'), /Newer/);
  f.bodies.delete('main');
  pull = await f.run(['pull', 'dashboard', 'main']);
  assert.match(pull.stderr, /sync does not import deletions/);
  pull = await f.run(['pull', 'dashboard', 'main', '--accept-deletion']);
  assert.match(pull.stderr, /only applies to editor configs/);
});

test('overlapping component paths and files inside owned dirs are refused', async () => {
  const f = await setup();
  await mkdir(join(f.cwd, 'a', 'b'), { recursive: true });
  await writeFile(join(f.cwd, 'a', 'b', 'x.py'), 'x');
  await writeFile(join(f.cwd, 'a', 'c.py'), 'x');
  await f.manifest();
  await f.enroll();
  await f.manifest(
    { kind: 'custom-component', id: 'one_comp', dir: 'a/b' },
    { kind: 'custom-component', id: 'two_comp', dir: 'a' }
  );
  let result = await f.run(['plan']);
  assert.match(result.stderr, /overlaps/);
  await writeFile(join(f.cwd, 'a', 'body.json'), '{}');
  await f.manifest(
    { kind: 'custom-component', id: 'one_comp', dir: 'a' },
    { kind: 'script', id: 's', file: 'a/body.json' }
  );
  result = await f.run(['plan']);
  assert.match(result.stderr, /inside owned directory/);
});

test('component tombstones and bad entry shapes are refused', async () => {
  const f = await setup();
  await f.manifest();
  await f.enroll();
  await f.manifest({ kind: 'custom-component', id: 'my_comp', delete: true });
  let result = await f.run(['plan']);
  assert.match(result.stderr, /tombstones are not supported/);
  await f.manifest({ kind: 'dashboard', id: 'main', delete: true });
  result = await f.run(['plan']);
  assert.match(result.stderr, /tombstones are not supported/);
});

test('adopt and pull a component through the SSH route', async () => {
  const f = await setup();
  const live = tree({ 'manifest.json': '{}', 'init.py': 'x = 1\n' });
  f.ssh.respond = () => ({ code: 0, stdout: live.stdout });
  f.ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  await f.manifest();
  await f.enroll();
  const adopt = await f.run(['adopt', 'custom-component', 'my_comp']);
  assert.equal(adopt.exitCode, 0, adopt.stderr);
  assert.equal(JSON.parse(adopt.stdout).dir, 'custom_components/my_comp');
  assert.equal(
    await readFile(join(f.cwd, 'custom_components', 'my_comp', 'init.py'), 'utf8'),
    'x = 1\n'
  );
  const updated = tree({ 'manifest.json': '{}', 'init.py': 'x = 2\n' });
  f.ssh.respond = () => ({ code: 0, stdout: updated.stdout });
  f.ssh.respondBytes = () => ({ code: 0, stdout: updated.archive });
  const pull = await f.run(['pull', 'custom-component', 'my_comp']);
  assert.equal(pull.exitCode, 0, pull.stderr);
  assert.equal(
    await readFile(join(f.cwd, 'custom_components', 'my_comp', 'init.py'), 'utf8'),
    'x = 2\n'
  );
});

test('adopt keeps a non-UTF-8 component file as-is', async () => {
  const f = await setup();
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe]);
  const entries: [string, Buffer][] = [
    ['init.py', Buffer.from('x = 1\n')],
    ['icon.png', png]
  ];
  const stdout = `root /config\n${entries
    .map(
      ([path, bytes]) =>
        `${createHash('sha256').update(bytes).digest('hex')} ${bytes.length} ${path}`
    )
    .join('\n')}\n`;
  const archive = tarBytes(entries.map(([path, bytes]) => ({ path, bytes })));
  f.ssh.respond = () => ({ code: 0, stdout });
  f.ssh.respondBytes = () => ({ code: 0, stdout: archive });
  await f.manifest();
  await f.enroll();
  const adopt = await f.run(['adopt', 'custom-component', 'my_comp']);
  assert.equal(adopt.exitCode, 0, adopt.stderr);
  const written = await readFile(join(f.cwd, 'custom_components', 'my_comp', 'icon.png'));
  assert.deepEqual(written, png);
});

test('an unlisted component is unavailable in plan and refused in adopt', async () => {
  const f = await setup({ components: [] });
  f.ssh.respond = () => ({ code: 4, stdout: 'root /config\n' });
  await f.manifest();
  await f.enroll();
  const adopt = await f.run(['adopt', 'custom-component', 'my_comp']);
  assert.match(adopt.stderr, /does not allow component/);
  await f.manifest({ kind: 'custom-component', id: 'my_comp', dir: 'cc' });
  await mkdir(join(f.cwd, 'cc'), { recursive: true });
  await writeFile(join(f.cwd, 'cc', 'a.py'), 'x');
  const plan = await f.plan();
  assert.equal(plan.outcomes[0].outcome, 'unavailable');
});

test('a changed SSH target or config folder refuses until re-enroll', async () => {
  const f = await setup();
  const live = tree({ 'a.py': 'x' });
  f.ssh.respond = () => ({ code: 0, stdout: live.stdout });
  f.ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  await f.manifest();
  await f.enroll();
  await f.run(['adopt', 'custom-component', 'my_comp']);
  // configRoot now pinned at /config; a different resolved root refuses
  f.ssh.respond = () => ({ code: 0, stdout: live.stdout.replace('root /config', 'root /other') });
  let plan = await f.plan();
  assert.equal(plan.outcomes[0].outcome, 'unavailable');
  // changed ssh target also refuses
  f.ssh.respond = () => ({ code: 0, stdout: live.stdout });
  await f.contexts({ ssh: 'root@elsewhere' });
  plan = await f.plan();
  assert.equal(plan.outcomes[0].outcome, 'unavailable');
  const pull = await f.run(['pull', 'custom-component', 'my_comp']);
  assert.match(pull.stderr, /re-enroll/);
});

test('component update verifies read-back and marks restartRequired', async () => {
  const f = await setup();
  const live = tree({ 'a.py': 'old' });
  f.ssh.respond = () => ({ code: 0, stdout: live.stdout });
  f.ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  await f.manifest();
  await f.enroll();
  await f.run(['adopt', 'custom-component', 'my_comp']);
  await writeFile(join(f.cwd, 'custom_components', 'my_comp', 'a.py'), 'new');
  const updated = tree({ 'a.py': 'new' });
  let pushed = false;
  f.ssh.respond = () => ({ code: 0, stdout: pushed ? updated.stdout : live.stdout });
  f.ssh.respondBytes = (command) => {
    if (command.includes('tar -cf')) return { code: 0, stdout: live.archive };
    pushed = true;
    return { code: 0, stdout: Buffer.from('moved a.py\n') };
  };
  const plan = await f.plan();
  assert.equal(plan.outcomes[0].operation, 'update');
  const applied = await f.apply(plan.planId);
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.equal(JSON.parse(applied.stdout).restartRequired, true);
  const journal = await f.inspect(JSON.parse(applied.stdout).journalId);
  assert.equal(journal.operations[0].restartRequired, true);
  // read-back ran the manifest script (ssh, not sshBytes) after the transfer
  assert.ok(f.ssh.calls.length >= 3);
  // no HA write commands were sent for the component op
  assert.equal(f.ha.sent.filter((m) => m['type'] === 'lovelace/config/save').length, 0);
});

test('omitted live files block the plan; stale remote hash fails the op', async () => {
  const f = await setup();
  const live = tree({ 'a.py': 'x', 'extra.py': 'y' });
  f.ssh.respond = () => ({ code: 0, stdout: live.stdout });
  f.ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  await f.manifest();
  await f.enroll();
  await f.run(['adopt', 'custom-component', 'my_comp']);
  const { rm } = await import('node:fs/promises');
  await rm(join(f.cwd, 'custom_components', 'my_comp', 'extra.py'));
  let plan = await f.plan();
  assert.equal(plan.outcomes[0].blocked, 'unsupported: would remove live files: extra.py');
  // restore the file, then fail the remote guard recheck at dispatch (exit 20)
  const { writeFile: wf } = await import('node:fs/promises');
  await wf(join(f.cwd, 'custom_components', 'my_comp', 'extra.py'), 'y');
  await wf(join(f.cwd, 'custom_components', 'my_comp', 'a.py'), 'changed');
  f.ssh.respondBytes = (command) =>
    command.includes('tar -cf') ? { code: 0, stdout: live.archive } : { code: 20 };
  plan = await f.plan();
  assert.equal(plan.outcomes[0].operation, 'update');
  const applied = await f.apply(plan.planId);
  assert.notEqual(applied.exitCode, 0);
  assert.match(applied.stderr, /changed between the check and the write/);
  const journal = await f.inspect(applied.stderr.match(/journal ([\da-f-]{36})/)![1]!);
  assert.equal(journal.operations[0].outcome, 'failed');
});

test('an interrupted component write is reconciled on the next apply', async () => {
  const f = await setup();
  const live = tree({ 'a.py': 'old' });
  const updated = tree({ 'a.py': 'new' });
  f.ssh.respond = () => ({ code: 0, stdout: live.stdout });
  f.ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  await f.manifest();
  await f.enroll();
  await f.run(['adopt', 'custom-component', 'my_comp']);
  await writeFile(join(f.cwd, 'custom_components', 'my_comp', 'a.py'), 'new');
  f.ssh.respondBytes = (command) =>
    command.includes('tar -cf')
      ? { code: 0, stdout: live.archive }
      : { code: 255, stdout: Buffer.from('moved a.py\n'), stderr: 'lost' };
  const plan = await f.plan();
  const applied = await f.apply(plan.planId);
  assert.notEqual(applied.exitCode, 0);
  assert.match(applied.stderr, /unknown: a\.py|a\.py/);
  const journalId = applied.stderr.match(/journal ([\da-f-]{36})/)![1]!;
  const journal = await f.inspect(journalId);
  assert.equal(journal.operations[0].outcome, 'unknown');
  // next apply reconciles: live now equals desired
  f.ssh.respond = () => ({ code: 0, stdout: updated.stdout });
  const second = await f.apply(plan.planId);
  assert.notEqual(second.exitCode, 0);
  const reconciled = await f.inspect(journalId);
  assert.equal(reconciled.operations[0].outcome, 'verified');
  assert.equal(reconciled.operations[0].restartRequired, true);
});

test('a local component edit after planning fails preflight', async () => {
  const f = await setup();
  const live = tree({ 'a.py': 'old' });
  f.ssh.respond = () => ({ code: 0, stdout: live.stdout });
  f.ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  await f.manifest();
  await f.enroll();
  await f.run(['adopt', 'custom-component', 'my_comp']);
  await writeFile(join(f.cwd, 'custom_components', 'my_comp', 'a.py'), 'new');
  const plan = await f.plan();
  await writeFile(join(f.cwd, 'custom_components', 'my_comp', 'a.py'), 'newer');
  const applied = await f.apply(plan.planId);
  assert.notEqual(applied.exitCode, 0);
  assert.match(applied.stderr, /changed since planning|no longer match/);
});
