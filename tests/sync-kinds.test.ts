import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { manifestHash } from '../src/components.ts';
import { normalizeHelper, type HelperDomain } from '../src/helpers.ts';
import { parseTar, tarBytes } from '../src/tar.ts';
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
    writeFile(join(cwd, 'hactl-sync.json'), JSON.stringify({ version: 2, resources }));
  const dash: {
    url_path: string;
    id: string;
    title: string;
    icon?: string;
    require_admin?: boolean;
    show_in_sidebar?: boolean;
    mode: 'storage' | 'yaml';
  }[] = [];
  const dashboards = (list: { url_path: string; mode?: 'storage' | 'yaml'; title?: string }[]) => {
    dash.splice(
      0,
      dash.length,
      ...list.map((item) => ({
        url_path: item.url_path,
        id: item.url_path.replaceAll('-', '_'),
        title: item.title ?? item.url_path,
        mode: item.mode ?? ('storage' as const)
      }))
    );
  };
  const bodies = new Map<string, unknown>();
  const helpers = new Map<string, Record<string, unknown>>();
  let saveError: { code: string; message: string } | undefined;
  ha.onCommand = (command, message) => {
    if (command === 'get_panels') {
      ha.results['get_panels'] = {
        'media-browser': {},
        map: {},
        ...Object.fromEntries(dash.map((item) => [item.url_path, {}]))
      };
    }
    if (command === 'lovelace/dashboards/list') {
      ha.results['lovelace/dashboards/list'] = dash.map((entry) => ({ ...entry }));
    }
    if (command === 'lovelace/dashboards/create') {
      const entry = {
        url_path: String(message?.['url_path'] ?? ''),
        id: String(message?.['url_path'] ?? '').replaceAll('-', '_'),
        title: String(message?.['title'] ?? ''),
        ...(message?.['icon'] !== undefined ? { icon: String(message['icon']) } : {}),
        require_admin: message?.['require_admin'] === true,
        show_in_sidebar: message?.['show_in_sidebar'] !== false,
        mode: 'storage' as const
      };
      dash.push(entry);
      ha.results['lovelace/dashboards/create'] = entry;
    }
    if (command === 'lovelace/dashboards/update') {
      const entry = dash.find((item) => item.id === message?.['dashboard_id']);
      if (entry !== undefined) {
        if (message?.['title'] !== undefined) entry.title = String(message['title']);
        if (message?.['icon'] !== undefined) {
          if (message['icon'] === null) delete entry.icon;
          else entry.icon = String(message['icon']);
        }
        if (message?.['require_admin'] !== undefined)
          entry.require_admin = message['require_admin'] === true;
        if (message?.['show_in_sidebar'] !== undefined)
          entry.show_in_sidebar = message['show_in_sidebar'] === true;
        ha.results['lovelace/dashboards/update'] = entry;
      }
    }
    if (command === 'lovelace/dashboards/delete') {
      const index = dash.findIndex((item) => item.id === message?.['dashboard_id']);
      if (index >= 0) dash.splice(index, 1);
      ha.results['lovelace/dashboards/delete'] = null;
    }
    if (command === 'lovelace/config/delete') {
      bodies.delete(String(message?.['url_path']));
      ha.results['lovelace/config/delete'] = null;
    }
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
      if (saveError !== undefined) {
        ha.failures['lovelace/config/save'] = saveError;
      } else {
        delete ha.failures['lovelace/config/save'];
        bodies.set(String(message?.['url_path']), message?.['config']);
        ha.results['lovelace/config/save'] = null;
      }
    }
    const helper = /^(input_\w+|counter|timer|schedule)\/(list|create|update|delete)$/.exec(
      command
    );
    if (helper !== null) {
      const [domain, op] = [helper[1]! as HelperDomain, helper[2]!];
      if (op === 'list') {
        ha.results[command] = [...helpers.entries()]
          .filter(([key]) => key.startsWith(`${domain}.`))
          .map(([, item]) => item);
      } else if (op === 'create') {
        const { id: _reqId, type: _cmd, ...fields } = message ?? {};
        const name = String(fields['name']);
        const item = { id: name, ...normalizeHelper(domain, name, fields) };
        helpers.set(`${domain}.${name}`, item);
        ha.results[command] = { id: name };
      } else if (op === 'update') {
        const item = helpers.get(`${domain}.${String(message?.[`${domain}_id`])}`);
        if (item !== undefined) {
          const { id: _reqId, type: _cmd, ...fields } = message ?? {};
          delete fields[`${domain}_id`];
          Object.assign(item, fields);
          ha.results[command] = { ...item };
        }
      } else {
        helpers.delete(`${domain}.${String(message?.[`${domain}_id`])}`);
        ha.results[command] = null;
      }
    }
  };
  ha.results['get_config'] = { state: 'RUNNING', recovery_mode: false };
  const enroll = () => run(['enroll', 'home', url + '/']);
  const plan = async () => {
    const result = await run(['plan']);
    assert.equal(result.exitCode, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const apply = (id: string) => run(['apply', id, '--approve', id]);
  const inspect = async (id: string) => JSON.parse((await run(['journal', id])).stdout);
  const meta = (title = 'main') => ({
    title,
    icon: null,
    sidebar: true,
    requireAdmin: false
  });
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
    dash,
    bodies,
    helpers,
    meta,
    setSaveError: (error: typeof saveError) => {
      saveError = error;
    },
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
    { kind: 'dashboard', id: 'main', file: 'dashboard-main.yaml', meta: f.meta() }
  ]);
});

test('adopting a dashboard with token-bearing content is refused', async () => {
  const f = await setup();
  f.dashboards([{ url_path: 'main' }]);
  f.bodies.set('main', { token: 'abc.def.ghi', note: 'abc.def.ghi and a REDACTED mark' });
  await f.manifest();
  await f.enroll();
  const adopt = await f.run(['adopt', 'dashboard', 'main']);
  assert.notEqual(adopt.exitCode, 0);
  assert.match(
    adopt.stderr,
    /shared redaction would prevent a deployable export of dashboard "main": body\.token \(the context token\), and 1 more/
  );
  assert.doesNotMatch(adopt.stderr, /abc\.def\.ghi/);
  await assert.rejects(stat(join(f.cwd, 'dashboard-main.yaml')));
});

test('unlisted dashboards plan a create; yaml-mode and recovery ones are unavailable', async () => {
  const f = await setup();
  f.dashboards([{ url_path: 'yml', mode: 'yaml' }]);
  await f.manifest(
    { kind: 'dashboard', id: 'gone', file: 'gone.yaml', meta: f.meta('gone') },
    { kind: 'dashboard', id: 'yml', file: 'yml.yaml', meta: f.meta('yml') }
  );
  await writeFile(join(f.cwd, 'gone.yaml'), 'views: []\n');
  await writeFile(join(f.cwd, 'yml.yaml'), 'views: []\n');
  await f.enroll();
  const plan = await f.plan();
  const outcomes = plan.outcomes.map(
    (item: { readonly id: string; readonly outcome: string }) => `${item.id}:${item.outcome}`
  );
  assert.deepEqual(outcomes, ['gone:local-only', 'yml:unavailable']);
  assert.equal(plan.outcomes[0].operation, 'create');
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

test('a listed dashboard without a body is owned, then planned as a first save', async () => {
  const f = await setup();
  f.dashboards([{ url_path: 'main' }]);
  await f.manifest();
  await f.enroll();
  const adopt = await f.run(['adopt', 'dashboard', 'main']);
  assert.equal(adopt.exitCode, 0, adopt.stderr);
  const manifest = JSON.parse(await readFile(join(f.cwd, 'hactl-sync.json'), 'utf8'));
  assert.deepEqual(manifest.resources[0], {
    kind: 'dashboard',
    id: 'main',
    file: 'dashboard-main.yaml',
    meta: f.meta()
  });
  assert.equal(await readFile(join(f.cwd, 'dashboard-main.yaml'), 'utf8'), '{}\n\n');
  const plan = await f.plan();
  assert.equal(plan.outcomes[0].outcome, 'local-only');
  assert.equal(plan.outcomes[0].operation, 'update');
  const applied = await f.apply(plan.planId);
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.deepEqual(f.bodies.get('main'), {});
  assert.equal((await f.plan()).outcomes[0].outcome, 'unchanged');
});

test('dashboard pull replaces the local body; --accept-deletion imports a deletion', async () => {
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
  f.dash.splice(0);
  f.bodies.delete('main');
  pull = await f.run(['pull', 'dashboard', 'main']);
  assert.match(pull.stderr, /accept-deletion/);
  pull = await f.run(['pull', 'dashboard', 'main', '--accept-deletion']);
  assert.equal(pull.exitCode, 0, pull.stderr);
  assert.equal(JSON.parse(pull.stdout).deleted, true);
  const manifest = JSON.parse(await readFile(join(f.cwd, 'hactl-sync.json'), 'utf8'));
  assert.deepEqual(manifest.resources, []);
  await assert.rejects(stat(join(f.cwd, 'dashboard-main.yaml')));
  assert.equal((await f.plan()).outcomes.length, 0);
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

test('a pruned component plans and applies a folder purge; delete:true fails validation', async () => {
  const f = await setup();
  const live = tree({ 'manifest.json': '{}', 'init.py': 'x = 1\n' });
  let purged = false;
  f.ssh.respond = () => (purged ? { code: 4 } : { code: 0, stdout: live.stdout });
  f.ssh.respondBytes = (command) => {
    if (command.includes('tar -cf')) return { code: 0, stdout: live.archive };
    purged = true;
    return { code: 0, stdout: Buffer.from('removed manifest.json\nremoved init.py\n') };
  };
  await f.manifest();
  await f.enroll();
  assert.equal((await f.run(['adopt', 'custom-component', 'my_comp'])).exitCode, 0);
  await f.manifest();
  await rm(join(f.cwd, 'custom_components', 'my_comp'), { recursive: true });
  const plan = await f.plan();
  assert.equal(plan.outcomes[0].pruned, true);
  assert.equal(plan.outcomes[0].outcome, 'local-only');
  assert.equal(plan.outcomes[0].operation, 'delete');
  const applied = await f.apply(plan.planId);
  assert.equal(applied.exitCode, 0, applied.stderr);
  const journal = await f.inspect(JSON.parse(applied.stdout).journalId);
  assert.equal(journal.operations[0].outcome, 'verified');
  assert.equal(journal.operations[0].restartRequired, true);
  const write = f.ssh.calls.find((call) => call.input !== undefined)!;
  const archive = new Map(parseTar(write.input!).map((entry) => [entry.path, entry.bytes]));
  assert.deepEqual(archive.get('remove')?.toString('utf8'), 'init.py\nmanifest.json\n');
  assert.ok(archive.has('purge'));
  assert.equal((await f.plan()).outcomes.length, 0);
  await f.manifest({ kind: 'custom-component', id: 'my_comp', delete: true });
  assert.match((await f.run(['plan'])).stderr, /^config_error:/);
  await f.manifest({ kind: 'dashboard', id: 'main', delete: true });
  assert.match((await f.run(['plan'])).stderr, /^config_error:/);
});

test('a component prune is blocked while an integration entry uses the domain', async () => {
  const f = await setup();
  const live = tree({ 'manifest.json': '{}' });
  f.ssh.respond = () => ({ code: 0, stdout: live.stdout });
  f.ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  f.ha.results['config_entries/get'] = [
    { entry_id: 'e1', domain: 'my_comp' },
    { entry_id: 'e2', domain: 'other' }
  ];
  await f.manifest();
  await f.enroll();
  assert.equal((await f.run(['adopt', 'custom-component', 'my_comp'])).exitCode, 0);
  await f.manifest();
  await rm(join(f.cwd, 'custom_components', 'my_comp'), { recursive: true });
  const plan = await f.plan();
  assert.equal(plan.outcomes[0].pruned, true);
  assert.equal(plan.outcomes[0].outcome, 'local-only');
  assert.match(
    plan.outcomes[0].blocked,
    /integration entry still uses custom component "my_comp".*integration delete e1/
  );
  const applied = await f.apply(plan.planId);
  assert.match(applied.stderr, /blocked by custom-component "my_comp"/);
  assert.equal(
    f.ssh.calls.filter((call) => call.input !== undefined).length,
    0,
    'no write was dispatched'
  );
});

test('an integration entry appearing after the plan blocks the prune at apply', async () => {
  const f = await setup();
  const live = tree({ 'manifest.json': '{}' });
  f.ssh.respond = () => ({ code: 0, stdout: live.stdout });
  f.ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  await f.manifest();
  await f.enroll();
  assert.equal((await f.run(['adopt', 'custom-component', 'my_comp'])).exitCode, 0);
  await f.manifest();
  await rm(join(f.cwd, 'custom_components', 'my_comp'), { recursive: true });
  const plan = await f.plan();
  assert.equal(plan.outcomes[0].operation, 'delete');
  f.ha.results['config_entries/get'] = [{ entry_id: 'e3', domain: 'my_comp' }];
  const applied = await f.apply(plan.planId);
  assert.notEqual(applied.exitCode, 0);
  assert.match(applied.stderr, /conflict:.*integration entry still uses custom component/s);
  assert.equal(
    f.ssh.calls.filter((call) => call.input !== undefined).length,
    0,
    'no write was dispatched'
  );
});

test('a pruned component already gone in HA converges and forgets its baseline', async () => {
  const f = await setup();
  const live = tree({ 'manifest.json': '{}' });
  f.ssh.respond = () => ({ code: 0, stdout: live.stdout });
  f.ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  await f.manifest();
  await f.enroll();
  assert.equal((await f.run(['adopt', 'custom-component', 'my_comp'])).exitCode, 0);
  await f.manifest();
  await rm(join(f.cwd, 'custom_components', 'my_comp'), { recursive: true });
  f.ssh.respond = () => ({ code: 4 });
  const plan = await f.plan();
  assert.equal(plan.outcomes[0].pruned, true);
  assert.equal(plan.outcomes[0].outcome, 'converged');
  const applied = await f.apply(plan.planId);
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.equal(
    f.ssh.calls.filter((call) => call.input !== undefined).length,
    0,
    'no write was dispatched'
  );
  assert.equal((await f.plan()).outcomes.length, 0);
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
  assert.match(pull.stderr, /Re-enroll/);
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
  // read-back ran the manifest script (text, not bytes) after the transfer
  assert.ok(f.ssh.calls.length >= 3);
  // no HA write commands were sent for the component op
  assert.equal(f.ha.sent.filter((m) => m['type'] === 'lovelace/config/save').length, 0);
});

test('omitted live files plan an update that removes them; preimage saves the bytes', async () => {
  const f = await setup();
  const live = tree({ 'a.py': 'x', 'extra.py': 'y' });
  const updated = tree({ 'a.py': 'x' });
  let removed = false;
  f.ssh.respond = () => ({ code: 0, stdout: removed ? updated.stdout : live.stdout });
  f.ssh.respondBytes = (command) => {
    if (command.includes('tar -cf')) return { code: 0, stdout: live.archive };
    removed = true;
    return { code: 0, stdout: Buffer.from('removed extra.py\n') };
  };
  await f.manifest();
  await f.enroll();
  await f.run(['adopt', 'custom-component', 'my_comp']);
  await rm(join(f.cwd, 'custom_components', 'my_comp', 'extra.py'));
  const plan = await f.plan();
  assert.equal(plan.outcomes[0].outcome, 'local-only');
  assert.equal(plan.outcomes[0].operation, 'update');
  assert.deepEqual(plan.outcomes[0].changes.removed, ['extra.py']);
  const applied = await f.apply(plan.planId);
  assert.equal(applied.exitCode, 0, applied.stderr);
  const write = f.ssh.calls.find((call) => call.input !== undefined)!;
  const archive = new Map(parseTar(write.input!).map((entry) => [entry.path, entry.bytes]));
  assert.deepEqual(archive.get('remove')?.toString('utf8'), 'extra.py\n');
  assert.ok(!archive.has('purge'));
  const { journalId } = JSON.parse(applied.stdout);
  const preimage = JSON.parse(
    await readFile(join(f.privateRoot, 'preimages', journalId, '0', 'manifest.json'), 'utf8')
  );
  assert.deepEqual(preimage.removed, ['extra.py']);
  assert.equal(
    (
      await readFile(join(f.privateRoot, 'preimages', journalId, '0', 'files', 'extra.py'), 'utf8')
    ).toString(),
    'y'
  );
  const journal = await f.inspect(journalId);
  assert.equal(journal.operations[0].outcome, 'verified');
  assert.equal(journal.operations[0].restartRequired, true);
});

test('a component file edited in HA and omitted locally blocks the removal', async () => {
  const f = await setup();
  const live = tree({ 'a.py': 'x', 'extra.py': 'y' });
  const edited = tree({ 'a.py': 'x', 'extra.py': 'changed on the instance' });
  f.ssh.respond = () => ({ code: 0, stdout: live.stdout });
  f.ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  await f.manifest();
  await f.enroll();
  await f.run(['adopt', 'custom-component', 'my_comp']);
  f.ssh.respond = () => ({ code: 0, stdout: edited.stdout });
  await rm(join(f.cwd, 'custom_components', 'my_comp', 'extra.py'));
  const plan = await f.plan();
  assert.equal(plan.outcomes[0].outcome, 'divergent');
  assert.equal(plan.outcomes[0].operation, undefined);
});

test('an interrupted removal keeps the baseline until the manifest verifies', async () => {
  const f = await setup();
  const live = tree({ 'a.py': 'x', 'extra.py': 'y' });
  f.ssh.respond = () => ({ code: 0, stdout: live.stdout });
  f.ssh.respondBytes = (command) =>
    command.includes('tar -cf')
      ? { code: 0, stdout: live.archive }
      : { code: 255, stdout: Buffer.from('removed extra.py\n'), stderr: 'lost' };
  await f.manifest();
  await f.enroll();
  await f.run(['adopt', 'custom-component', 'my_comp']);
  await rm(join(f.cwd, 'custom_components', 'my_comp', 'extra.py'));
  const plan = await f.plan();
  const applied = await f.apply(plan.planId);
  assert.notEqual(applied.exitCode, 0);
  assert.match(applied.stderr, /Removed unknown: extra\.py/);
  const journalId = applied.stderr.match(/journal ([\da-f-]{36})/)![1]!;
  assert.equal((await f.inspect(journalId)).operations[0].outcome, 'unknown');
  // live still lists extra.py: the baseline stays live's and the plan still proposes the removal
  const next = await f.plan();
  assert.equal(next.outcomes[0].operation, 'update');
  assert.deepEqual(next.outcomes[0].changes.removed, ['extra.py']);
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

test('dashboard entries without meta and meta on other kinds are refused', async () => {
  const f = await setup();
  await f.manifest();
  await f.enroll();
  await f.manifest({ kind: 'dashboard', id: 'main', file: 'main.yaml' });
  await writeFile(join(f.cwd, 'main.yaml'), 'views: []\n');
  assert.match((await f.run(['plan'])).stderr, /^config_error:.*meta/);
  await f.manifest({
    kind: 'dashboard',
    id: 'main',
    file: 'main.yaml',
    meta: { ...f.meta(), extra: true }
  });
  assert.match((await f.run(['plan'])).stderr, /^config_error:.*meta/);
  await f.manifest({ kind: 'script', id: 's', file: 's.json', meta: f.meta() });
  await writeFile(join(f.cwd, 's.json'), '{}');
  assert.match((await f.run(['plan'])).stderr, /^config_error:.*meta/);
  assert.equal(f.ha.sent.filter((m) => m['type'] !== 'auth').length, 0);
});

test('a title-only pull updates meta and leaves the body file untouched', async () => {
  const f = await setup();
  f.dashboards([{ url_path: 'main' }]);
  f.bodies.set('main', { views: [{ title: 'Old' }] });
  await f.manifest();
  await f.enroll();
  await f.run(['adopt', 'dashboard', 'main']);
  const before = await readFile(join(f.cwd, 'dashboard-main.yaml'), 'utf8');
  f.dash[0]!.title = 'Renamed';
  const pull = await f.run(['pull', 'dashboard', 'main']);
  assert.equal(pull.exitCode, 0, pull.stderr);
  assert.equal(await readFile(join(f.cwd, 'dashboard-main.yaml'), 'utf8'), before);
  const manifest = JSON.parse(await readFile(join(f.cwd, 'hactl-sync.json'), 'utf8'));
  assert.equal(manifest.resources[0].meta.title, 'Renamed');
  assert.equal((await f.plan()).outcomes[0].outcome, 'unchanged');
});

test('a panel-served path blocks the dashboard create', async () => {
  const f = await setup();
  await f.manifest({ kind: 'dashboard', id: 'map', file: 'map.yaml', meta: f.meta('Map') });
  await writeFile(join(f.cwd, 'map.yaml'), 'views: []\n');
  await f.enroll();
  const plan = await f.plan();
  assert.equal(plan.outcomes[0].outcome, 'divergent');
  assert.match(plan.outcomes[0].blocked, /already serves a panel/);
});

test('an approved dashboard prune deletes it through the adapter', async () => {
  const f = await setup();
  f.dashboards([{ url_path: 'main' }]);
  f.bodies.set('main', { views: [] });
  await f.manifest();
  await f.enroll();
  await f.run(['adopt', 'dashboard', 'main']);
  await f.manifest();
  const plan = await f.plan();
  assert.equal(plan.outcomes[0].pruned, true);
  assert.equal(plan.outcomes[0].operation, 'delete');
  const applied = await f.apply(plan.planId);
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.equal(f.dash.length, 0);
  const journal = await f.inspect(JSON.parse(applied.stdout).journalId);
  assert.equal(journal.operations[0].outcome, 'verified');
  assert.equal((await f.plan()).outcomes.length, 0);
});

test('a body removed while listed reports drift and is never pulled as a deletion', async () => {
  const f = await setup();
  f.dashboards([{ url_path: 'main' }]);
  f.bodies.set('main', { views: [] });
  await f.manifest();
  await f.enroll();
  await f.run(['adopt', 'dashboard', 'main']);
  f.bodies.delete('main');
  const plan = await f.plan();
  assert.equal(plan.outcomes[0].outcome, 'HA-only');
  /* eslint-disable no-await-in-loop -- Check both pull variants on the same state. */
  for (const args of [
    ['pull', 'dashboard', 'main'],
    ['pull', 'dashboard', 'main', '--accept-deletion']
  ]) {
    assert.match((await f.run(args)).stderr, /no stored body/);
  }
  /* eslint-enable no-await-in-loop */
  const manifest = JSON.parse(await readFile(join(f.cwd, 'hactl-sync.json'), 'utf8'));
  assert.equal(manifest.resources[0].file, 'dashboard-main.yaml');
});

test('a failed body save after create is finished by the next plan', async () => {
  const f = await setup();
  f.dashboards([]);
  await f.manifest({
    kind: 'dashboard',
    id: 'new-board',
    file: 'new.yaml',
    meta: f.meta('New')
  });
  await writeFile(join(f.cwd, 'new.yaml'), 'views: []\n');
  await f.enroll();
  const first = await f.plan();
  assert.equal(first.outcomes[0].operation, 'create');
  f.setSaveError({ code: 'write_failed', message: 'disk full' });
  const failed = await f.apply(first.planId);
  assert.notEqual(failed.exitCode, 0);
  assert.equal(f.dash.length, 1);
  f.setSaveError(undefined);
  assert.match((await f.apply(first.planId)).stderr, /interrupted apply/);
  const next = await f.plan();
  assert.equal(next.outcomes[0].outcome, 'local-only');
  assert.equal(next.outcomes[0].operation, 'update');
  const applied = await f.apply(next.planId);
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.deepEqual(f.bodies.get('new-board'), { views: [] });
  assert.equal((await f.plan()).outcomes[0].outcome, 'unchanged');
});

test('helper sync lifecycle: create, update and prune', async () => {
  const f = await setup();
  await f.manifest({ kind: 'helper', id: 'input_boolean.flag', file: 'flag.json' });
  await writeFile(join(f.cwd, 'flag.json'), '{}');
  await f.enroll();
  const create = await f.plan();
  assert.equal(create.outcomes[0].operation, 'create');
  let applied = await f.apply(create.planId);
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.deepEqual(f.helpers.get('input_boolean.flag'), { id: 'flag', name: 'flag' });
  await writeFile(join(f.cwd, 'flag.json'), '{"name":"Named"}');
  const update = await f.plan();
  assert.equal(update.outcomes[0].operation, 'update');
  applied = await f.apply(update.planId);
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.equal(f.helpers.get('input_boolean.flag')?.['name'], 'Named');
  await f.manifest();
  const remove = await f.plan();
  assert.equal(remove.outcomes[0].operation, 'delete');
  applied = await f.apply(remove.planId);
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.equal(f.helpers.size, 0);
});

test('helper bodies omitting stored defaults show no drift; bodies with an id are refused', async () => {
  const f = await setup();
  f.helpers.set('counter.score', {
    id: 'score',
    name: 'score',
    initial: 0,
    maximum: null,
    minimum: null,
    restore: true,
    step: 1
  });
  await f.manifest();
  await f.enroll();
  const adopt = await f.run(['adopt', 'helper', 'counter.score']);
  assert.equal(adopt.exitCode, 0, adopt.stderr);
  assert.equal(JSON.parse(adopt.stdout).file, 'helper-counter.score.json');
  await writeFile(join(f.cwd, 'helper-counter.score.json'), '{"name":"score"}');
  assert.equal((await f.plan()).outcomes[0].outcome, 'unchanged');
  await writeFile(join(f.cwd, 'helper-counter.score.json'), '{"id":"score","name":"score"}');
  assert.match((await f.run(['plan'])).stderr, /^config_error:.*no id/);
});

test('a YAML-defined helper is unavailable in plan', async () => {
  const f = await setup();
  f.ha.results['config/entity_registry/list'] = [
    { platform: 'input_boolean', unique_id: 'yaml_flag', entity_id: 'input_boolean.yaml_flag' }
  ];
  f.ha.results['get_states'] = [
    {
      entity_id: 'input_boolean.yaml_flag',
      state: 'off',
      attributes: {},
      last_changed: '2026-01-01T00:00:00Z'
    }
  ];
  await f.manifest({ kind: 'helper', id: 'input_boolean.yaml_flag', file: 'flag.json' });
  await writeFile(join(f.cwd, 'flag.json'), '{}');
  await f.enroll();
  assert.equal((await f.plan()).outcomes[0].outcome, 'unavailable');
});

test('helper pull --accept-deletion removes the entry and its baseline', async () => {
  const f = await setup();
  f.helpers.set('input_boolean.flag', { id: 'flag', name: 'flag' });
  await f.manifest();
  await f.enroll();
  assert.equal((await f.run(['adopt', 'helper', 'input_boolean.flag'])).exitCode, 0);
  f.helpers.clear();
  assert.match((await f.run(['pull', 'helper', 'input_boolean.flag'])).stderr, /accept-deletion/);
  const pull = await f.run(['pull', 'helper', 'input_boolean.flag', '--accept-deletion']);
  assert.equal(pull.exitCode, 0, pull.stderr);
  const manifest = JSON.parse(await readFile(join(f.cwd, 'hactl-sync.json'), 'utf8'));
  assert.deepEqual(manifest.resources, []);
  await assert.rejects(stat(join(f.cwd, 'helper-input_boolean.flag.json')));
  assert.equal((await f.plan()).outcomes.length, 0);
});

test('unbaselined dashboard and component entries converge, then apply records baselines', async () => {
  const f = await setup();
  f.dashboards([{ url_path: 'main' }]);
  f.bodies.set('main', { views: [{ title: 'Home' }] });
  const live = tree({ 'manifest.json': '{}', 'init.py': 'x = 1\n' });
  f.ssh.respond = () => ({ code: 0, stdout: live.stdout });
  f.ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  await writeFile(join(f.cwd, 'dashboard-main.yaml'), 'views:\n  - title: Home\n');
  await mkdir(join(f.cwd, 'custom_components', 'my_comp'), { recursive: true });
  await writeFile(join(f.cwd, 'custom_components', 'my_comp', 'manifest.json'), '{}');
  await writeFile(join(f.cwd, 'custom_components', 'my_comp', 'init.py'), 'x = 1\n');
  await f.manifest(
    { kind: 'dashboard', id: 'main', file: 'dashboard-main.yaml', meta: f.meta() },
    { kind: 'custom-component', id: 'my_comp', dir: 'custom_components/my_comp' }
  );
  await f.enroll();
  const plan = await f.plan();
  assert.deepEqual(
    plan.outcomes.map((item: { outcome: string }) => item.outcome),
    ['converged', 'converged']
  );
  const applied = await f.apply(plan.planId);
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.equal(f.ha.sent.filter((m) => m['type'] === 'lovelace/config/save').length, 0);
  const next = await f.plan();
  assert.deepEqual(
    next.outcomes.map((item: { outcome: string }) => item.outcome),
    ['unchanged', 'unchanged']
  );
});

test('adopt --overwrite replaces an unbaselined dashboard body and refreshes meta', async () => {
  const f = await setup();
  f.dashboards([{ url_path: 'main', title: 'New title' }]);
  f.bodies.set('main', { views: [{ title: 'Live' }] });
  await writeFile(join(f.cwd, 'main.yaml'), 'views: []\n');
  await f.manifest({ kind: 'dashboard', id: 'main', file: 'main.yaml', meta: f.meta('Old') });
  await f.enroll();
  const adopt = await f.run(['adopt', 'dashboard', 'main', '--overwrite']);
  assert.equal(adopt.exitCode, 0, adopt.stderr);
  const out = JSON.parse(adopt.stdout);
  assert.equal(out.overwritten, true);
  assert.equal(out.file, 'main.yaml');
  assert.match(await readFile(join(f.cwd, 'main.yaml'), 'utf8'), /title: Live/);
  const manifest = JSON.parse(await readFile(join(f.cwd, 'hactl-sync.json'), 'utf8'));
  assert.equal(manifest.resources[0].meta.title, 'New title');
  assert.equal((await f.plan()).outcomes[0].outcome, 'unchanged');
});

test('adopt --overwrite replaces the files of an unbaselined component dir', async () => {
  const f = await setup();
  const live = tree({ 'a.py': 'live', 'b.py': 'new' });
  f.ssh.respond = () => ({ code: 0, stdout: live.stdout });
  f.ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  await mkdir(join(f.cwd, 'cc'), { recursive: true });
  await writeFile(join(f.cwd, 'cc', 'a.py'), 'stale');
  await f.manifest({ kind: 'custom-component', id: 'my_comp', dir: 'cc' });
  await f.enroll();
  const adopt = await f.run(['adopt', 'custom-component', 'my_comp', '--overwrite']);
  assert.equal(adopt.exitCode, 0, adopt.stderr);
  const out = JSON.parse(adopt.stdout);
  assert.equal(out.overwritten, true);
  assert.equal(out.dir, 'cc');
  assert.equal(await readFile(join(f.cwd, 'cc', 'a.py'), 'utf8'), 'live');
  assert.equal(await readFile(join(f.cwd, 'cc', 'b.py'), 'utf8'), 'new');
  assert.equal((await f.plan()).outcomes[0].outcome, 'unchanged');
});

test('adopt --path places a dashboard body and a component directory', async () => {
  const f = await setup();
  f.dashboards([{ url_path: 'main' }]);
  f.bodies.set('main', { views: [{ title: 'Home' }] });
  const live = tree({ 'manifest.json': '{}', 'init.py': 'x = 1\n' });
  f.ssh.respond = () => ({ code: 0, stdout: live.stdout });
  f.ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  await f.manifest();
  assert.equal((await f.enroll()).stderr, '');

  const board = await f.run(['adopt', 'dashboard', 'main', '--path', 'boards/main.yaml']);
  assert.equal(board.exitCode, 0, board.stderr);
  assert.equal(JSON.parse(board.stdout).file, 'boards/main.yaml');
  assert.match(await readFile(join(f.cwd, 'boards', 'main.yaml'), 'utf8'), /title: Home/);

  const comp = await f.run([
    'adopt',
    'custom-component',
    'my_comp',
    '--path',
    'integrations/my_comp'
  ]);
  assert.equal(comp.exitCode, 0, comp.stderr);
  assert.equal(JSON.parse(comp.stdout).dir, 'integrations/my_comp');
  assert.equal(
    await readFile(join(f.cwd, 'integrations', 'my_comp', 'init.py'), 'utf8'),
    'x = 1\n'
  );

  // a .json path is the wrong body type for a dashboard
  assert.match(
    (await f.run(['adopt', 'dashboard', 'main', '--path', 'boards/x.json'])).stderr,
    /^usage_error:/
  );
  // an escaping path is refused for a component directory
  assert.match(
    (await f.run(['adopt', 'custom-component', 'my_comp', '--path', '../x'])).stderr,
    /^usage_error:/
  );
});

test('adopt renders a helper path from the manifest layout', async () => {
  const f = await setup();
  f.helpers.set('input_boolean.flag', { id: 'flag', name: 'flag' });
  await writeFile(
    join(f.cwd, 'hactl-sync.json'),
    JSON.stringify({
      version: 2,
      layout: { helper: 'helpers/{id}.json' },
      resources: []
    })
  );
  assert.equal((await f.enroll()).stderr, '');
  const adopt = await f.run(['adopt', 'helper', 'input_boolean.flag']);
  assert.equal(adopt.exitCode, 0, adopt.stderr);
  assert.equal(JSON.parse(adopt.stdout).file, 'helpers/input_boolean.flag.json');
  assert.deepEqual(
    JSON.parse(await readFile(join(f.cwd, 'helpers', 'input_boolean.flag.json'), 'utf8')),
    {
      name: 'flag'
    }
  );
});
