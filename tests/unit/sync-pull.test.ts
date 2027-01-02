import assert from 'node:assert/strict';
import { renameSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { configHash } from '../../src/apply/store.ts';
import { tempDir } from '../temp-dir.ts';
import { answerManifests, jsonResponse, remoteComponent, saveAsHa } from './helpers.ts';
import {
  automationConfig,
  scriptConfig,
  sceneConfig,
  setup,
  lockPath,
  readLock,
  writeLock,
  lockedIds,
  someHash,
  scripts,
  scriptRow,
  renamedLamp
} from './sync-helpers.ts';

test('a failed second read leaves no partial status and checkpoints only completed pulls', async () => {
  const { cwd, run, fetch } = await setup(
    new Map([['script:a', saveAsHa('script', 'a', scriptConfig)]])
  );
  await mkdir(join(cwd, 'scripts'));
  await writeFile(join(cwd, 'scripts/a.yaml'), 'alias: Old\nsequence: []\n');
  await writeFile(join(cwd, 'scripts/b.yaml'), 'alias: Old\nsequence: []\n');
  const old = configHash({ alias: 'Old', sequence: [] });
  await writeLock(cwd, { script: { a: old, b: old } });
  const respond = fetch.respond;
  fetch.respond = (req) =>
    req.url.endsWith('/script/config/b') ? jsonResponse({}, 500) : respond(req);
  const status = await run(['sync', 'status']);
  assert.equal(status.stdout, '');
  assert.match(status.stderr, /^ha_error/);
  const result = await run(['sync', 'pull']);
  assert.match(result.stderr, /^ha_error/);
  const lock = await readLock(cwd);
  assert.notEqual(lock['script']?.['a']?.hash, old);
  assert.equal(lock['script']?.['b']?.hash, old);
  assert.match(await readFile(join(cwd, 'scripts/a.yaml'), 'utf8'), /Wake up/);
  assert.match(await readFile(join(cwd, 'scripts/b.yaml'), 'utf8'), /Old/);
});

test('pulling several items uses one connection and each unique ID once', async () => {
  const { run, cwd, ha } = await setup(scripts('a', 'b', 'c'));
  const pull = ['sync', 'pull', 'script', 'b', 'a', 'b'];
  assert.deepEqual((await run([...pull, '--dry-run'])).json(), [
    { kind: 'script', id: 'b', operation: 'create', remote: 'added' },
    { kind: 'script', id: 'a', operation: 'create', remote: 'added' }
  ]);
  assert.deepEqual(await readdir(cwd), []);
  const connections = ha.urls.length;
  assert.deepEqual((await run(pull)).json(), [
    { kind: 'script', id: 'b', operation: 'create', remote: 'added' },
    { kind: 'script', id: 'a', operation: 'create', remote: 'added' }
  ]);
  assert.equal(ha.urls.length, connections + 1);
  assert.deepEqual((await readdir(join(cwd, 'scripts'))).sort(), ['a.yaml', 'b.yaml']);
  assert.deepEqual(lockedIds(await readLock(cwd), 'script'), ['a', 'b']);
});

test('a refused item stops a pull of several before anything is written, naming all', async () => {
  const { run, cwd, store } = await setup(scripts('a', 'b'));
  await run(['sync', 'pull', 'script', 'b']);
  const edited = join(cwd, 'scripts', 'b.yaml');
  await writeFile(edited, 'alias: Mine\nsequence: []\n');
  const lock = await readFile(lockPath(cwd));
  for (const flags of [[], ['--dry-run']]) {
    // eslint-disable-next-line no-await-in-loop -- Execution first, then its preview.
    const result = await run(['sync', 'pull', 'script', 'a', 'b', 'gone', 'lost', ...flags]);
    assert.equal(result.stdout, '');
    assert.match(
      result.stderr,
      /^conflict: 3 of 4 items refused, nothing was changed: .*b\.yaml" has local edits; .*"gone" does not exist; .*"lost" does not exist/
    );
  }
  assert.deepEqual(await readdir(join(cwd, 'scripts')), ['b.yaml']);
  assert.deepEqual(await readFile(lockPath(cwd)), lock);
  store.configs.delete('script:a');
  assert.match(
    (await run(['sync', 'pull', 'script', 'a', 'gone'])).stderr,
    /^not_found: 2 of 2 items refused/
  );
});

test('a pull of several reads each item once and writes nothing if a read fails', async () => {
  const { run, cwd, fetch } = await setup(scripts('a', 'b'));
  const respond = fetch.respond;
  fetch.respond = (request) => {
    if (request.url.endsWith('/script/config/b')) throw new TypeError('down');
    return respond(request);
  };
  const pull = ['sync', 'pull', 'script', 'a', 'b'];
  assert.match((await run(pull)).stderr, /^unreachable:/);
  assert.deepEqual(await readdir(cwd), []);
  fetch.respond = respond;
  const before = fetch.requests.length;
  assert.equal((await run(pull)).exitCode, 0);
  assert.equal(fetch.requests.length, before + 2);
  assert.deepEqual(lockedIds(await readLock(cwd), 'script'), ['a', 'b']);
});

test('parallel reads stay bounded and report the first failure in order', async () => {
  const ids = Array.from({ length: 20 }, (_, index) => `s${String(index).padStart(2, '0')}`);
  const { run, cwd, fetch } = await setup(scripts(...ids));
  await writeLock(cwd, { script: Object.fromEntries(ids.map((id) => [id, someHash])) });
  await run(['sync', 'pull', '--force']);
  await writeLock(cwd, { script: Object.fromEntries(ids.map((id) => [id, someHash])) });
  const respond = fetch.respond;
  let active = 0;
  let peak = 0;
  fetch.respond = async (request) => {
    peak = Math.max(peak, ++active);
    // The later failure arrives first.
    await new Promise((resolve) => setTimeout(resolve, request.url.endsWith('/s03') ? 15 : 1));
    active -= 1;
    return /\/s0[35]$/.test(request.url)
      ? jsonResponse({ message: request.url.slice(-3) }, 500)
      : respond(request);
  };
  const { stderr } = await run(['sync', 'pull']);
  assert.match(stderr, /^ha_error:.*s03.*\(pulling scripts\/s03\.yaml\)/);
  assert.equal(peak, 8);
  const lock = await readLock(cwd);
  assert.deepEqual(
    ids.filter((id) => lock['script']?.[id]?.hash !== someHash),
    ['s00', 's01', 's02']
  );
});

test('pulling both IDs of a renamed entity is checked as a whole', async () => {
  const { run, cwd } = await renamedLamp();
  const taken = await run(['sync', 'pull', 'entity', 'light.reading_lamp', 'light.lamp']);
  assert.match(taken.stderr, /^conflict:.*is taken/);
  assert.deepEqual(lockedIds(await readLock(cwd), 'entity'), ['light.lamp']);
  const moved = await run(['sync', 'pull', 'entity', 'light.lamp', 'light.reading_lamp']);
  assert.equal(moved.exitCode, 0, moved.stderr);
  assert.deepEqual(lockedIds(await readLock(cwd), 'entity'), ['light.reading_lamp']);
});

test('a bare pull without a lock fails config_error without contacting HA', async () => {
  const { run, cwd, ha, fetch } = await setup();
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^config_error: no hactl-lock\.json here/);
  assert.match(result.stderr, /hactl sync pull <kind> <id>/);
  await assert.rejects(readFile(lockPath(cwd), 'utf8'), { code: 'ENOENT' });
  assert.equal(ha.urls.length, 0);
  assert.equal(fetch.requests.length, 0);
});

test('sync pull automation writes the file and adds it to the lock', async () => {
  const form = saveAsHa('automation', 'evening_lights', automationConfig);
  const configs = new Map<string, unknown>([['automation:evening_lights', form]]);
  const { run, cwd } = await setup(configs);
  const result = await run(['sync', 'pull', 'automation', 'evening_lights']);
  assert.equal(result.exitCode, 0, result.stderr);
  const file = await readFile(join(cwd, 'automations', 'evening_lights.yaml'), 'utf8');
  assert.match(file, /alias: Evening\n/);
  assert.match(file, /triggers:/);
  assert.deepEqual(await readLock(cwd), {
    automation: { evening_lights: { hash: configHash(form) } }
  });
});

test('sync pull component mirrors the live tree', async () => {
  const { run, cwd, ssh } = await setup();
  const live = remoteComponent({ 'a.py': 'alpha', 'sub/b.py': 'beta' });
  ssh.respond = () => ({ code: 0, stdout: live.manifestOut });
  assert.deepEqual((await run(['sync', 'pull', 'component', 'my_int', '--dry-run'])).json(), [
    { kind: 'component', id: 'my_int', operation: 'create', remote: 'added' }
  ]);
  assert.deepEqual(await readdir(cwd), []);
  assert.equal(ssh.calls.length, 1);
  ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  const result = await run(['sync', 'pull', 'component', 'my_int']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await readFile(join(cwd, 'custom_components', 'my_int', 'a.py'), 'utf8'), 'alpha');
  assert.equal(
    await readFile(join(cwd, 'custom_components', 'my_int', 'sub', 'b.py'), 'utf8'),
    'beta'
  );
  assert.deepEqual(await readLock(cwd), { component: { my_int: { hash: live.hash } } });
  const count = ssh.calls.length;
  await mkdir(join(cwd, 'custom_components', 'my_int', '__pycache__'));
  await writeFile(join(cwd, 'custom_components', 'my_int', '__pycache__', 'test.pyc'), 'ignored');
  assert.equal((await run(['sync', 'forget', 'component', 'my_int'])).exitCode, 0);
  assert.deepEqual(await readdir(join(cwd, 'custom_components')), []);
  assert.equal(ssh.calls.length, count);
});

test('sync pull quotes a string a YAML 1.1 parser reads as a sexagesimal number', async () => {
  const form = saveAsHa('automation', 'evening', {
    ...automationConfig,
    trigger: [{ platform: 'sun', event: 'sunset', offset: '0:00:00' }]
  });
  const { run, cwd } = await setup(new Map([['automation:evening', form]]));
  const result = await run(['sync', 'pull', 'automation', 'evening']);
  assert.equal(result.exitCode, 0, result.stderr);
  const text = await readFile(join(cwd, 'automations', 'evening.yaml'), 'utf8');
  assert.match(text, /offset: "0:00:00"\n/);
  assert.deepEqual(parse(text), form);
  assert.deepEqual(parse(text, { version: '1.1' }), form);
});

test('sync pull quotes a string a YAML 1.1 parser reads as a boolean', async () => {
  const form = saveAsHa('automation', 'evening', {
    ...automationConfig,
    condition: [{ condition: 'state', entity_id: 'light.kitchen', state: 'on' }]
  });
  const { run, cwd } = await setup(new Map([['automation:evening', form]]));
  const result = await run(['sync', 'pull', 'automation', 'evening']);
  assert.equal(result.exitCode, 0, result.stderr);
  const text = await readFile(join(cwd, 'automations', 'evening.yaml'), 'utf8');
  assert.match(text, /state: "on"\n/);
  assert.deepEqual(parse(text), form);
  assert.deepEqual(parse(text, { version: '1.1' }), form);
});

test('sync pull quotes a string only a YAML 1.2 parser reads as a number', async () => {
  const { run, cwd, store } = await setup();
  const form = { name: 'Code', initial: '0o12' };
  store.helpers.set('input_text.code', {
    id: 'code',
    domain: 'input_text',
    settings: { id: 'code', ...form }
  });
  const result = await run(['sync', 'pull', 'helper', 'input_text.code']);
  assert.equal(result.exitCode, 0, result.stderr);
  const text = await readFile(join(cwd, 'helpers', 'input_text.code.yaml'), 'utf8');
  assert.match(text, /initial: "0o12"\n/);
  assert.deepEqual(parse(text), form);
  assert.deepEqual(parse(text, { version: '1.1' }), form);
});

test('sync pull writes unambiguous strings, numbers and booleans plain', async () => {
  const form = saveAsHa('script', 'wake_up', {
    ...scriptConfig,
    sequence: [
      {
        action: 'light.turn_on',
        target: { entity_id: 'light.kitchen' },
        data: { name: 'kitchen', count: 12, flag: true }
      }
    ]
  });
  const { run, cwd } = await setup(new Map([['script:wake_up', form]]));
  const result = await run(['sync', 'pull', 'script', 'wake_up']);
  assert.equal(result.exitCode, 0, result.stderr);
  const text = await readFile(join(cwd, 'scripts', 'wake_up.yaml'), 'utf8');
  assert.match(text, /name: kitchen\n/);
  assert.match(text, /count: 12\n/);
  assert.match(text, /flag: true\n/);
  assert.deepEqual(parse(text), form);
  assert.deepEqual(parse(text, { version: '1.1' }), form);
});

test('sync pull refreshes locked files and removes items HA no longer has', async () => {
  const configs = new Map<string, unknown>([
    ['script:wake_up', saveAsHa('script', 'wake_up', scriptConfig)]
  ]);
  const { run, cwd, store } = await setup(configs);
  store.helpers.set('input_boolean.guest_mode', {
    id: 'guest_mode',
    domain: 'input_boolean',
    settings: { id: 'guest_mode', name: 'Guest mode' }
  });
  await run(['sync', 'pull', 'script', 'wake_up']);
  await run(['sync', 'pull', 'helper', 'input_boolean.guest_mode']);
  // A UI edit on the script and the helper deleted in the UI.
  const edited = saveAsHa('script', 'wake_up', { ...scriptConfig, alias: 'Edited' });
  store.configs.set('script:wake_up', edited);
  store.helpers.delete('input_boolean.guest_mode');
  await mkdir(join(cwd, 'dashboards'), { recursive: true });
  await writeFile(join(cwd, 'dashboards', 'keep-board.yaml'), 'title: Keep\n');
  const before = await readFile(lockPath(cwd));
  assert.deepEqual((await run(['sync', 'pull', '--dry-run'])).json(), [
    { kind: 'script', id: 'wake_up', operation: 'update', remote: 'modified' },
    { kind: 'helper', id: 'input_boolean.guest_mode', operation: 'delete', remote: 'deleted' }
  ]);
  assert.deepEqual(await readFile(lockPath(cwd)), before);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    { kind: 'script', id: 'wake_up', operation: 'update', remote: 'modified' },
    { kind: 'helper', id: 'input_boolean.guest_mode', operation: 'delete', remote: 'deleted' }
  ]);
  const file = await readFile(join(cwd, 'scripts', 'wake_up.yaml'), 'utf8');
  assert.match(file, /alias: Edited\n/);
  // The gone helper's file and lock entry are removed.
  assert.deepEqual(await readdir(join(cwd, 'helpers')), []);
  // The unmanaged dashboard file is left untouched.
  assert.match(await readFile(join(cwd, 'dashboards', 'keep-board.yaml'), 'utf8'), /title: Keep/);
  assert.deepEqual(await readLock(cwd), { script: { wake_up: { hash: configHash(edited) } } });
});

test('pull preview separates lock-only, unchanged and protected local changes', async () => {
  const { cwd, run } = await setup(
    new Map([['script:wake_up', saveAsHa('script', 'wake_up', scriptConfig)]])
  );
  const target = ['sync', 'pull', 'script', 'wake_up'];
  const file = join(cwd, 'scripts', 'wake_up.yaml');
  await mkdir(join(cwd, 'scripts'));
  await writeFile(file, JSON.stringify(scriptConfig));
  const row = { kind: 'script', id: 'wake_up' };
  assert.deepEqual((await run([...target, '--dry-run'])).json(), [
    { ...row, operation: 'lock', local: 'added', remote: 'added', same: true }
  ]);
  assert.deepEqual(await readdir(cwd), ['scripts']);
  await run(target);
  const preview = ['sync', 'pull', '--dry-run'];
  assert.deepEqual((await run(preview)).json(), []);
  await writeFile(file, 'alias: Local\nsequence: []\n');
  assert.deepEqual((await run(preview)).json(), [{ ...row, operation: 'skip', local: 'modified' }]);
  assert.match((await run([...target, '--dry-run'])).stderr, /^conflict/);
  assert.deepEqual((await run([...preview, '--force'])).json(), [
    { ...row, operation: 'update', local: 'modified' }
  ]);
  assert.match(await readFile(file, 'utf8'), /^alias: Local/);
});

test('a byte-only edit during pull prevents even a forced overwrite', async () => {
  const { run, cwd, fetch } = await setup(
    new Map([['script:wake_up', saveAsHa('script', 'wake_up', scriptConfig)]])
  );
  await mkdir(join(cwd, 'scripts'));
  const path = join(cwd, 'scripts', 'wake_up.yaml');
  const edited = join(await tempDir(), 'edited.yaml');
  const text = 'alias: Local\nsequence: []\n';
  await writeFile(path, text);
  const respond = fetch.respond;
  fetch.respond = (request) => {
    if (request.url.endsWith('/config/wake_up')) {
      // Replaced in one step, as a parallel read must not see a half-written file.
      writeFileSync(edited, '# new\n' + text);
      renameSync(edited, path);
    }
    return respond(request);
  };
  const result = await run(['sync', 'pull', 'script', 'wake_up', '--force']);
  assert.match(result.stderr, /^conflict: .*changed during sync/);
  assert.equal(await readFile(path, 'utf8'), '# new\n' + text);
  assert.deepEqual(await readdir(cwd), ['scripts']);
});

test('a targeted pull refuses to replace a locally edited file', async () => {
  const configs = new Map<string, unknown>([
    ['script:wake_up', saveAsHa('script', 'wake_up', scriptConfig)]
  ]);
  const { run, cwd, store } = await setup(configs);
  await run(['sync', 'pull', 'script', 'wake_up']);
  store.configs.set(
    'script:wake_up',
    saveAsHa('script', 'wake_up', { ...scriptConfig, alias: 'Edited in HA' })
  );
  const file = join(cwd, 'scripts', 'wake_up.yaml');
  await writeFile(file, 'alias: Edited locally\nsequence: []\n');
  const lockBefore = await readFile(lockPath(cwd), 'utf8');
  const result = await run(['sync', 'pull', 'script', 'wake_up']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /conflict/);
  assert.match(result.stderr, /scripts\/wake_up\.yaml/);
  assert.match(result.stderr, /outside the workspace and retry.*--force.*discard/);
  // File and lock entry are untouched.
  assert.equal(await readFile(file, 'utf8'), 'alias: Edited locally\nsequence: []\n');
  assert.equal(await readFile(lockPath(cwd), 'utf8'), lockBefore);
});

test('a targeted pull --force replaces a locally edited file', async () => {
  const configs = new Map<string, unknown>([
    ['script:wake_up', saveAsHa('script', 'wake_up', scriptConfig)]
  ]);
  const { run, cwd, store } = await setup(configs);
  await run(['sync', 'pull', 'script', 'wake_up']);
  const edited = saveAsHa('script', 'wake_up', { ...scriptConfig, alias: 'Edited in HA' });
  store.configs.set('script:wake_up', edited);
  const file = join(cwd, 'scripts', 'wake_up.yaml');
  await writeFile(file, 'alias: Edited locally\nsequence: []\n');
  const result = await run(['sync', 'pull', '--force', 'script', 'wake_up']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(await readFile(file, 'utf8'), /alias: Edited in HA\n/);
  assert.deepEqual(await readLock(cwd), { script: { wake_up: { hash: configHash(edited) } } });
});

test('sync pull lists locally edited files as skipped', async () => {
  const configs = new Map<string, unknown>([
    ['automation:evening', saveAsHa('automation', 'evening', automationConfig)],
    ['script:wake_up', saveAsHa('script', 'wake_up', scriptConfig)]
  ]);
  const { run, cwd, store } = await setup(configs);
  await run(['sync', 'pull', 'automation', 'evening']);
  await run(['sync', 'pull', 'script', 'wake_up']);
  // One edited file whose item is gone from HA, one still live but also edited there.
  store.configs.delete('automation:evening');
  store.configs.set(
    'script:wake_up',
    saveAsHa('script', 'wake_up', { ...scriptConfig, alias: 'Edited in HA' })
  );
  const file = join(cwd, 'automations', 'evening.yaml');
  await writeFile(file, 'alias: Edited locally\ntrigger: []\naction: []\n');
  await writeFile(join(cwd, 'scripts', 'wake_up.yaml'), 'alias: Edited locally\nsequence: []\n');
  const lockBefore = await readFile(lockPath(cwd), 'utf8');
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    { kind: 'automation', id: 'evening', operation: 'skip', local: 'modified', remote: 'deleted' },
    { kind: 'script', id: 'wake_up', operation: 'skip', local: 'modified', remote: 'modified' }
  ]);
  assert.equal(await readFile(file, 'utf8'), 'alias: Edited locally\ntrigger: []\naction: []\n');
  assert.equal(await readFile(lockPath(cwd), 'utf8'), lockBefore);
});

test('a commented file stays byte-identical across a pull', async () => {
  const configs = new Map<string, unknown>([
    ['automation:evening', saveAsHa('automation', 'evening', automationConfig)]
  ]);
  const { run, cwd } = await setup(configs);
  await run(['sync', 'pull', 'automation', 'evening']);
  const file = join(cwd, 'automations', 'evening.yaml');
  const commented = `${await readFile(file, 'utf8')}# Runs at dusk.\n`;
  await writeFile(file, commented);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), []);
  assert.equal(await readFile(file, 'utf8'), commented);
});

test('a reformatted file is replaced when it differs only in style', async () => {
  const configs = new Map<string, unknown>([
    ['script:wake_up', saveAsHa('script', 'wake_up', scriptConfig)]
  ]);
  const { run, cwd, store } = await setup(configs);
  await run(['sync', 'pull', 'script', 'wake_up']);
  const file = join(cwd, 'scripts', 'wake_up.yaml');
  // Same content, different style: indented list plus a comment.
  await writeFile(
    file,
    '# Hand-formatted.\nalias: Wake up\nsequence:\n    -   action: light.turn_on\n        target:\n            entity_id: light.kitchen\n'
  );
  const edited = saveAsHa('script', 'wake_up', { ...scriptConfig, alias: 'Edited in HA' });
  store.configs.set('script:wake_up', edited);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    { kind: 'script', id: 'wake_up', operation: 'update', remote: 'modified' }
  ]);
  assert.match(await readFile(file, 'utf8'), /alias: Edited in HA\n/);
  assert.deepEqual(await readLock(cwd), { script: { wake_up: { hash: configHash(edited) } } });
});

test('pull then push is all noops and a bare pull skips nothing', async () => {
  const configs = new Map<string, unknown>([
    ['automation:evening', saveAsHa('automation', 'evening', automationConfig)],
    ['script:wake_up', saveAsHa('script', 'wake_up', scriptConfig)],
    ['scene:party', saveAsHa('scene', 'party', sceneConfig)]
  ]);
  const { run, ssh, store } = await setup(configs);
  store.helpers.set('input_boolean.guest_mode', {
    id: 'guest_mode',
    domain: 'input_boolean',
    settings: { id: 'guest_mode', name: 'Guest mode' }
  });
  store.dashboards.set('board', {
    itemId: 'board-item',
    url_path: 'board',
    title: 'Board',
    icon: null,
    require_admin: false,
    show_in_sidebar: true,
    mode: 'storage',
    body: { views: [{ title: 'Home' }] }
  });
  const live = remoteComponent({ 'a.py': 'alpha', 'sub/b.py': 'beta' });
  answerManifests(
    ssh,
    { code: 0, stdout: live.manifestOut },
    { code: 0, stdout: live.manifestOut },
    { code: 0, stdout: live.manifestOut }
  );
  ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  const targets: [string, string][] = [
    ['automation', 'evening'],
    ['script', 'wake_up'],
    ['scene', 'party'],
    ['helper', 'input_boolean.guest_mode'],
    ['dashboard', 'board'],
    ['component', 'my_int']
  ];
  /* eslint-disable no-await-in-loop -- Sequential pulls build the workspace. */
  for (const [kind, id] of targets) {
    const pulled = await run(['sync', 'pull', kind, id]);
    assert.equal(pulled.exitCode, 0, `${kind}: ${pulled.stderr}`);
  }
  /* eslint-enable no-await-in-loop */
  const pushed = await run(['sync', 'push']);
  assert.equal(pushed.exitCode, 0, pushed.stderr);
  assert.deepEqual(pushed.json(), []);
  const pulled = await run(['sync', 'pull']);
  assert.equal(pulled.exitCode, 0, pulled.stderr);
  assert.deepEqual(pulled.json(), []);
  // The second pull matched the manifest, so the tree was fetched only once.
  assert.equal(ssh.calls.filter((call) => call.command.includes('tar -cf -')).length, 1);
});

test('sync pull entity writes the file and locks it with its registry id', async () => {
  const { run, cwd } = await setup();
  const result = await run(['sync', 'pull', 'entity', 'sensor.hall_temp']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    { kind: 'entity', id: 'sensor.hall_temp', operation: 'create', remote: 'added' }
  ]);
  const file = parse(
    await readFile(join(cwd, 'entities', 'sensor.hall_temp.yaml'), 'utf8')
  ) as Record<string, unknown>;
  assert.deepEqual(file, {
    name: 'Hall temperature',
    icon: null,
    area: 'hall',
    labels: [],
    aliases: [],
    hidden: false,
    disabled: false
  });
  const lock = await readLock(cwd);
  const entry = lock['entity']?.['sensor.hall_temp'];
  assert.equal(entry?.['id'], 'e2');
  assert.match(String(entry?.['hash']), /^[0-9a-f]{64}$/);
});

test('sync pull device writes the file and locks it', async () => {
  const { run, cwd } = await setup();
  const result = await run(['sync', 'pull', 'device', 'dev-kitchen']);
  assert.equal(result.exitCode, 0, result.stderr);
  const file = parse(await readFile(join(cwd, 'devices', 'dev-kitchen.yaml'), 'utf8')) as Record<
    string,
    unknown
  >;
  assert.deepEqual(file, { name: null, area: 'kitchen', labels: [], disabled: false });
  assert.deepEqual(lockedIds(await readLock(cwd), 'device'), ['dev-kitchen']);
});

test('pull writes every field of a registry item in a fixed order', async () => {
  const { run, cwd } = await setup();
  const expected = {
    'floors/attic': 'name: Attic\nlevel: null\nicon: mdi:home-roof\naliases:\n  - loft\n',
    'labels/night': 'name: Night\ndescription: Used at night\ncolor: blue\nicon: null\n',
    'areas/kitchen':
      'name: Kitchen\nfloor: null\nicon: null\naliases: []\nlabels: []\ntemperatureEntity: null\nhumidityEntity: null\n',
    'entities/sensor.unused':
      'name: null\nicon: null\narea: null\nlabels: []\naliases: []\nhidden: false\ndisabled: integration\n'
  };
  await run(['sync', 'pull', 'floor', 'attic']);
  await run(['sync', 'pull', 'label', 'night']);
  await run(['sync', 'pull', 'area', 'kitchen']);
  await run(['sync', 'pull', 'entity', 'sensor.unused']);
  for (const [path, text] of Object.entries(expected))
    // eslint-disable-next-line no-await-in-loop -- Name the first file that differs.
    assert.equal(await readFile(join(cwd, `${path}.yaml`), 'utf8'), text, path);
});

test('a targeted pull of an entity without a registry entry fails not_found with a hint', async () => {
  const { run } = await setup();
  const result = await run(['sync', 'pull', 'entity', 'sensor.nothing']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^not_found: entity "sensor\.nothing"/);
  assert.match(result.stderr, /unique ID/);
});

test('a lock registry id from another instance falls back to the entity id and is re-recorded', async () => {
  const { run, cwd } = await setup();
  await run(['sync', 'pull', 'entity', 'sensor.hall_temp']);
  const lock = await readLock(cwd);
  const entry = lock['entity']?.['sensor.hall_temp'];
  await writeLock(cwd, {
    entity: { 'sensor.hall_temp': { hash: String(entry?.['hash']), id: 'registry-id-elsewhere' } }
  });
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [{ kind: 'entity', id: 'sensor.hall_temp', operation: 'lock' }]);
  assert.equal((await readLock(cwd))['entity']?.['sensor.hall_temp']?.['id'], 'e2');
});

test('pull refreshes an entity re-registered under a new registry id', async () => {
  const { run, cwd, store } = await setup();
  await run(['sync', 'pull', 'entity', 'sensor.hall_temp']);
  const entry = store.entities.find((e) => e['entity_id'] === 'sensor.hall_temp')!;
  entry['id'] = 'e99';
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [{ kind: 'entity', id: 'sensor.hall_temp', operation: 'lock' }]);
  assert.equal((await readLock(cwd))['entity']?.['sensor.hall_temp']?.['id'], 'e99');
});

test('a deleted file stays deleted on a pull of everything until it is named or forced', async () => {
  const { run, cwd, store } = await setup(scripts('a', 'b'));
  await run(['sync', 'pull', 'script', 'a', 'b']);
  const lock = await readLock(cwd);
  await rm(join(cwd, 'scripts/a.yaml'));
  const skipped = [scriptRow('a', { operation: 'skip', local: 'deleted' })];
  assert.deepEqual((await run(['sync', 'pull'])).json(), skipped);
  assert.deepEqual(await readdir(join(cwd, 'scripts')), ['b.yaml']);
  assert.deepEqual(await readLock(cwd), lock);
  const restored = [scriptRow('a', { operation: 'create', local: 'deleted' })];
  assert.deepEqual((await run(['sync', 'pull', '--force', '--dry-run'])).json(), restored);
  assert.deepEqual((await run(['sync', 'pull', 'script', 'a'])).json(), restored);
  assert.deepEqual(await readdir(join(cwd, 'scripts')), ['a.yaml', 'b.yaml']);
  assert.ok(store.configs.has('script:a'));
});

test('pull moves the file and lock entry of an entity renamed in HA', async () => {
  const { run, cwd } = await renamedLamp();
  assert.deepEqual((await run(['sync', 'pull', '--dry-run'])).json(), [
    {
      kind: 'entity',
      id: 'light.lamp',
      operation: 'rename',
      remote: 'renamed',
      newId: 'light.reading_lamp'
    }
  ]);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    {
      kind: 'entity',
      id: 'light.lamp',
      operation: 'rename',
      remote: 'renamed',
      newId: 'light.reading_lamp'
    }
  ]);
  await assert.rejects(readFile(join(cwd, 'entities', 'light.lamp.yaml'), 'utf8'), {
    code: 'ENOENT'
  });
  assert.ok(await readFile(join(cwd, 'entities', 'light.reading_lamp.yaml'), 'utf8'));
  const lock = await readLock(cwd);
  assert.equal(lock['entity']?.['light.lamp'], undefined);
  assert.equal(lock['entity']?.['light.reading_lamp']?.['id'], 'e9');
});

test('a targeted pull of a renamed entity reports the old and new id', async () => {
  const { run, cwd } = await renamedLamp();
  const result = await run(['sync', 'pull', 'entity', 'light.lamp']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    {
      kind: 'entity',
      id: 'light.lamp',
      operation: 'rename',
      remote: 'renamed',
      newId: 'light.reading_lamp'
    }
  ]);
  await assert.rejects(readFile(join(cwd, 'entities', 'light.lamp.yaml'), 'utf8'), {
    code: 'ENOENT'
  });
  assert.equal((await readLock(cwd))['entity']?.['light.reading_lamp']?.['id'], 'e9');
});

test('pull skips a renamed entity whose file has local edits', async () => {
  const { run, cwd } = await renamedLamp();
  const file = join(cwd, 'entities', 'light.lamp.yaml');
  await writeFile(file, 'name: My lamp\n');
  const lockBefore = await readFile(lockPath(cwd), 'utf8');
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    {
      kind: 'entity',
      id: 'light.lamp',
      operation: 'skip',
      local: 'modified',
      remote: 'renamed',
      newId: 'light.reading_lamp'
    }
  ]);
  assert.equal(await readFile(file, 'utf8'), 'name: My lamp\n');
  assert.equal(await readFile(lockPath(cwd), 'utf8'), lockBefore);
});

test('pull skips a renamed entity whose new id already has a file', async () => {
  const { run, cwd } = await renamedLamp();
  await writeFile(join(cwd, 'entities', 'light.reading_lamp.yaml'), 'name: Other\n');
  const blocked = await run(['sync', 'pull', 'entity', 'light.lamp', '--force']);
  assert.equal(blocked.exitCode, 1);
  assert.match(blocked.stderr, /^conflict: .*\nhint: .*destination file.*lock entry/);
  assert.doesNotMatch(blocked.stderr, /--force/);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    {
      kind: 'entity',
      id: 'light.lamp',
      operation: 'skip',
      remote: 'renamed',
      newId: 'light.reading_lamp',
      occupied: true
    }
  ]);
  assert.equal(
    await readFile(join(cwd, 'entities', 'light.reading_lamp.yaml'), 'utf8'),
    'name: Other\n'
  );
});

test('a targeted pull of a renamed entity with local edits fails conflict', async () => {
  const { run, cwd } = await renamedLamp();
  await writeFile(join(cwd, 'entities', 'light.lamp.yaml'), 'name: My lamp\n');
  const result = await run(['sync', 'pull', 'entity', 'light.lamp']);
  assert.equal(result.exitCode, 1);
  assert.match(
    result.stderr,
    /^conflict: entity "light\.lamp" was renamed to "light\.reading_lamp"/
  );
});
