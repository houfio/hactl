import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { parseTar } from '../src/ha/tar.ts';
import type { FakeSsh } from './helpers.ts';
import { jsonResponse, remoteComponent, saveAsHa, setup as baseSetup, tempDir } from './helpers.ts';

const now = new Date('2026-01-01T09:00:00.000Z');

const automationConfig = {
  alias: 'Evening',
  trigger: [{ platform: 'state', entity_id: 'light.kitchen' }],
  action: [{ action: 'light.turn_on', target: { entity_id: 'light.kitchen' } }]
};

const scriptConfig = {
  alias: 'Wake up',
  sequence: [{ action: 'light.turn_on', target: { entity_id: 'light.kitchen' } }]
};

/** Answers the manifest calls (text ssh) from the queue; the tree export is a binary call. */
const answerManifests = (
  ssh: FakeSsh,
  ...answers: Partial<{ code: number; stdout: string; stderr: string }>[]
) => {
  const queue = [...answers];
  ssh.respond = () => queue.shift() ?? {};
};

async function setup(configs?: Map<string, unknown>) {
  const env = await baseSetup({
    install: { type: 'docker', container: 'ha' },
    ssh: 'lex@host'
  });
  for (const [key, value] of configs ?? []) {
    env.store.configs.set(key, value as Record<string, unknown>);
  }
  const cwd = await tempDir();
  /** Command names (REST `METHOD url` or `ws <command>`) in the order HA saw them. */
  const events: string[] = [];
  const respond = env.fetch.respond;
  env.fetch.respond = (request) => {
    const editor = /\/api\/config\/(automation|script|scene)\/config\/(.+)$/.exec(request.url);
    const item = editor === null ? request.url : `${editor[1]}:${editor[2]}`;
    events.push(`${request.init?.method ?? 'GET'} ${item}`);
    return respond(request);
  };
  env.ha.onCommand = (command) => events.push(`ws ${command}`);
  const store = env.store as typeof env.store & { events: string[] };
  store.events = events;
  const run = (args: readonly string[], stdin?: string) => env.run(args, stdin, { cwd, now });
  return { run, ha: env.ha, fetch: env.fetch, ssh: env.ssh, cwd, home: env.home, store };
}

const lockPath = (cwd: string) => join(cwd, 'hactl-lock.json');
const readLock = async (cwd: string) =>
  JSON.parse(await readFile(lockPath(cwd), 'utf8')) as Record<string, string[]>;
const writeLock = (cwd: string, lock: Record<string, string[]>) =>
  writeFile(lockPath(cwd), JSON.stringify(lock));

// --- workspace layout ---

test('a wrong file type inside a kind folder fails config_error without contacting HA', async () => {
  const { run, cwd, ha, fetch } = await setup();
  await mkdir(join(cwd, 'automations'), { recursive: true });
  await writeFile(join(cwd, 'automations', 'evening.json'), '{}');
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^config_error: "automations\/evening\.json"/);
  assert.equal(fetch.requests.length, 0);
  assert.equal(ha.urls.length, 0);
});

test('files outside the kind folders are ignored', async () => {
  const { run, cwd } = await setup();
  await writeFile(join(cwd, 'README.md'), '# notes\n');
  await mkdir(join(cwd, '.git'));
  await writeFile(join(cwd, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { operations: [], restartRequired: false });
});

// --- lock file ---

test('a missing lock means nothing is managed', async () => {
  const { run } = await setup();
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { operations: [], restartRequired: false });
});

test('a malformed lock fails config_error', async () => {
  const { run, cwd } = await setup();
  /* eslint-disable no-await-in-loop -- Each malformed lock is checked on its own. */
  for (const body of [
    'not json',
    '{"snapshot": ["x"]}',
    '{"automation": ["a", "a"]}',
    '{"automation": "a"}'
  ]) {
    await writeFile(lockPath(cwd), body);
    const result = await run(['sync', 'push']);
    assert.equal(result.exitCode, 1, body);
    assert.match(result.stderr, /^config_error: hactl-lock\.json/, body);
  }
  /* eslint-enable no-await-in-loop */
});

// --- pull one ---

test('sync pull automation writes the file and adds it to the lock', async () => {
  const configs = new Map<string, unknown>([
    ['automation:evening_lights', saveAsHa('automation', 'evening_lights', automationConfig)]
  ]);
  const { run, cwd } = await setup(configs);
  const result = await run(['sync', 'pull', 'automation', 'evening_lights']);
  assert.equal(result.exitCode, 0, result.stderr);
  const file = await readFile(join(cwd, 'automations', 'evening_lights.yaml'), 'utf8');
  assert.match(file, /alias: Evening\n/);
  assert.match(file, /triggers:/);
  assert.deepEqual(await readLock(cwd), { automation: ['evening_lights'] });
});

test('sync pull component mirrors the live tree', async () => {
  const { run, cwd, ssh } = await setup();
  const live = remoteComponent({ 'a.py': 'alpha', 'sub/b.py': 'beta' });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  const result = await run(['sync', 'pull', 'component', 'my_int']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await readFile(join(cwd, 'custom_components', 'my_int', 'a.py'), 'utf8'), 'alpha');
  assert.equal(
    await readFile(join(cwd, 'custom_components', 'my_int', 'sub', 'b.py'), 'utf8'),
    'beta'
  );
  assert.deepEqual(await readLock(cwd), { component: ['my_int'] });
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

// --- pull all ---

test('sync pull refreshes locked files and removes items HA no longer has', async () => {
  const configs = new Map<string, unknown>([
    ['script:wake_up', saveAsHa('script', 'wake_up', { ...scriptConfig, alias: 'Edited' })]
  ]);
  const { run, cwd } = await setup(configs);
  await mkdir(join(cwd, 'scripts'), { recursive: true });
  await writeFile(join(cwd, 'scripts', 'wake_up.yaml'), 'alias: Old\nsequence: []\n');
  await mkdir(join(cwd, 'automations'), { recursive: true });
  await writeFile(join(cwd, 'automations', 'gone.yaml'), 'alias: Gone\n');
  await mkdir(join(cwd, 'dashboards'), { recursive: true });
  await writeFile(join(cwd, 'dashboards', 'keep-board.yaml'), 'title: Keep\n');
  await writeLock(cwd, { automation: ['gone'], script: ['wake_up'] });
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  const file = await readFile(join(cwd, 'scripts', 'wake_up.yaml'), 'utf8');
  assert.match(file, /alias: Edited\n/);
  // The gone automation's file and lock entry are removed.
  assert.deepEqual(await readdir(join(cwd, 'automations')), []);
  // The unlocked dashboard file is left untouched.
  assert.match(await readFile(join(cwd, 'dashboards', 'keep-board.yaml'), 'utf8'), /title: Keep/);
  assert.deepEqual(await readLock(cwd), { script: ['wake_up'] });
});

// --- push ---

test('push creates an unlocked file and locks the id', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'scripts'), { recursive: true });
  await writeFile(
    join(cwd, 'scripts', 'wake_up.yaml'),
    'alias: Wake up\nsequence:\n  - action: light.turn_on\n    target:\n      entity_id: light.kitchen\n'
  );
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    operations: [{ kind: 'script', id: 'wake_up', operation: 'create' }],
    restartRequired: false
  });
  assert.ok(store.configs.has('script:wake_up'));
  assert.deepEqual(await readLock(cwd), { script: ['wake_up'] });
});

test('push updates a locked file and takes over a live id for an unlocked one', async () => {
  const configs = new Map<string, unknown>([
    [
      'automation:evening',
      saveAsHa('automation', 'evening', { ...automationConfig, alias: 'Old' })
    ],
    ['script:take_over', saveAsHa('script', 'take_over', { ...scriptConfig, alias: 'Old' })]
  ]);
  const { run, cwd, store } = await setup(configs);
  await mkdir(join(cwd, 'automations'), { recursive: true });
  await writeFile(
    join(cwd, 'automations', 'evening.yaml'),
    'alias: Evening\ntriggers: []\nactions: []\n'
  );
  await mkdir(join(cwd, 'scripts'), { recursive: true });
  await writeFile(join(cwd, 'scripts', 'take_over.yaml'), 'alias: Taken\nsequence: []\n');
  await writeLock(cwd, { automation: ['evening'] });
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    operations: [
      { kind: 'script', id: 'take_over', operation: 'update' },
      { kind: 'automation', id: 'evening', operation: 'update' }
    ],
    restartRequired: false
  });
  assert.equal(
    (store.configs.get('automation:evening') as Record<string, unknown>)['alias'],
    'Evening'
  );
  assert.equal(
    (store.configs.get('script:take_over') as Record<string, unknown>)['alias'],
    'Taken'
  );
  assert.deepEqual(await readLock(cwd), {
    automation: ['evening'],
    script: ['take_over']
  });
});

test('push deletes a locked id whose file is gone', async () => {
  const configs = new Map<string, unknown>([
    ['automation:evening', saveAsHa('automation', 'evening', automationConfig)]
  ]);
  const { run, cwd, store } = await setup(configs);
  await writeLock(cwd, { automation: ['evening'] });
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    operations: [{ kind: 'automation', id: 'evening', operation: 'delete' }],
    restartRequired: false
  });
  assert.equal(store.configs.has('automation:evening'), false);
  assert.deepEqual(await readLock(cwd), {});
});

test('push never reads or changes items that are neither locked nor files', async () => {
  const configs = new Map<string, unknown>([
    ['automation:kitchen_motion', saveAsHa('automation', 'kitchen_motion', automationConfig)]
  ]);
  const { run, cwd, store } = await setup(configs);
  await writeLock(cwd, { automation: ['evening_lights'] });
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  const before = store.configs.get('automation:kitchen_motion');
  assert.deepEqual(store.configs.get('automation:kitchen_motion'), before);
  assert.equal(store.events.filter((event) => event.includes('kitchen_motion')).length, 0);
});

test('a lock entry removed by hand is no longer managed', async () => {
  const configs = new Map<string, unknown>([
    ['automation:evening', saveAsHa('automation', 'evening', automationConfig)]
  ]);
  const { run, cwd, store } = await setup(configs);
  // The file is gone and the lock no longer lists it: nothing to plan.
  await writeLock(cwd, {});
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { operations: [], restartRequired: false });
  assert.ok(store.configs.has('automation:evening'));
});

test('push --dry-run prints the planned non-noop operations and changes nothing', async () => {
  const configs = new Map<string, unknown>([
    ['automation:evening', saveAsHa('automation', 'evening', { ...automationConfig, alias: 'Old' })]
  ]);
  const { run, cwd, store } = await setup(configs);
  await mkdir(join(cwd, 'automations'), { recursive: true });
  await writeFile(
    join(cwd, 'automations', 'evening.yaml'),
    'alias: Evening\ntriggers: []\nactions: []\n'
  );
  await mkdir(join(cwd, 'scripts'), { recursive: true });
  await writeFile(join(cwd, 'scripts', 'wake_up.yaml'), 'alias: Wake up\nsequence: []\n');
  await writeLock(cwd, { automation: ['evening'] });
  const result = await run(['sync', 'push', '--dry-run']);
  assert.equal(result.exitCode, 0, result.stderr);
  const preview = result.json() as Record<string, unknown>[];
  assert.equal(preview.length, 2);
  assert.deepEqual(
    preview.map((entry) => [entry['kind'], entry['id'], entry['operation']]),
    [
      ['script', 'wake_up', 'create'],
      ['automation', 'evening', 'update']
    ]
  );
  assert.ok('diff' in preview[0]! && 'issues' in preview[0]!);
  // Nothing changed: no writes, no lock file.
  assert.equal(store.events.filter((event) => event.startsWith('POST')).length, 0);
  assert.equal(store.configs.has('script:wake_up'), false);
});

test('push creates helpers before the automation that references them', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'helpers'), { recursive: true });
  await writeFile(join(cwd, 'helpers', 'input_boolean.guest_mode.yaml'), 'name: Guest mode\n');
  await mkdir(join(cwd, 'automations'), { recursive: true });
  await writeFile(
    join(cwd, 'automations', 'guest.yaml'),
    'alias: Guest\ntrigger:\n  - platform: state\n    entity_id: input_boolean.guest_mode\naction:\n  - action: light.turn_on\n    target:\n      entity_id: light.kitchen\n'
  );
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  const order = store.events.filter(
    (event) => event === 'ws input_boolean/create' || event === 'POST automation:guest'
  );
  assert.deepEqual(order, ['ws input_boolean/create', 'POST automation:guest']);
  assert.ok(store.helpers.has('input_boolean.guest_mode'));
  assert.ok(store.configs.has('automation:guest'));
  assert.deepEqual(await readLock(cwd), {
    automation: ['guest'],
    helper: ['input_boolean.guest_mode']
  });
});

test('an unknown reference fails push before anything is written', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'automations'), { recursive: true });
  await writeFile(
    join(cwd, 'automations', 'bad.yaml'),
    'alias: Bad\ntrigger:\n  - platform: state\n    entity_id: light.nonexistent\naction:\n  - action: light.turn_on\n    target:\n      entity_id: light.kitchen\n'
  );
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^not_found: entity "light\.nonexistent"/);
  assert.match(result.stderr, /allow-unknown-refs/);
  assert.equal(store.events.filter((event) => event.startsWith('POST')).length, 0);
  assert.equal(store.configs.has('automation:bad'), false);
});

test('push --dry-run lists an unknown reference in issues', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'automations'), { recursive: true });
  await writeFile(
    join(cwd, 'automations', 'bad.yaml'),
    'alias: Bad\ntrigger:\n  - platform: state\n    entity_id: light.nonexistent\naction: []\n'
  );
  const result = await run(['sync', 'push', '--dry-run']);
  assert.equal(result.exitCode, 0, result.stderr);
  const preview = result.json() as Record<string, unknown>[];
  assert.equal(preview.length, 1);
  const issues = preview[0]!['issues'] as Record<string, unknown>[];
  assert.equal(issues.length, 1);
  assert.equal(issues[0]!['reference'], 'light.nonexistent');
  assert.equal(store.configs.has('automation:bad'), false);
});

test('push --allow-unknown-refs writes despite a missing reference', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'automations'), { recursive: true });
  await writeFile(
    join(cwd, 'automations', 'bad.yaml'),
    'alias: Bad\ntrigger:\n  - platform: state\n    entity_id: light.nonexistent\naction:\n  - action: light.turn_on\n    target:\n      entity_id: light.kitchen\n'
  );
  const result = await run(['sync', 'push', '--allow-unknown-refs']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(store.configs.has('automation:bad'));
});

test('push stops at the first failure, naming the item and the completed count', async () => {
  const { run, cwd, store, fetch } = await setup();
  const respond = fetch.respond;
  fetch.respond = (request) =>
    request.url.endsWith('/api/config/script/config/fails') && request.init?.method === 'POST'
      ? jsonResponse({ message: 'invalid config' }, 500)
      : respond(request);
  await mkdir(join(cwd, 'scripts'), { recursive: true });
  /* eslint-disable no-await-in-loop -- Files are written one at a time. */
  for (const id of ['a_first', 'fails', 'z_last']) {
    await writeFile(join(cwd, 'scripts', `${id}.yaml`), `alias: ${id}\nsequence: []\n`);
  }
  /* eslint-enable no-await-in-loop */
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /script "fails" after 1 completed operation\(s\)/);
  assert.ok(store.configs.has('script:a_first'));
  assert.equal(store.configs.has('script:z_last'), false);
  // The first create was already locked.
  assert.deepEqual(await readLock(cwd), { script: ['a_first'] });
});

test('push updates a component and reports restartRequired', async () => {
  const { run, cwd, ssh, store } = await setup();
  const source = join(cwd, 'custom_components', 'my_int');
  await mkdir(source, { recursive: true });
  await writeFile(join(source, 'a.py'), 'new');
  const live = remoteComponent({ 'a.py': 'old', 'legacy.py': 'x' });
  const desired = remoteComponent({ 'a.py': 'new' });
  answerManifests(
    ssh,
    { code: 0, stdout: live.manifestOut },
    { code: 0, stdout: desired.manifestOut }
  );
  let uploaded: Buffer | undefined;
  ssh.respondBytes = (_command, input) => {
    if (input === undefined) return { code: 0, stdout: live.archive };
    uploaded = Buffer.from(input as Uint8Array);
    return { code: 0 };
  };
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    operations: [{ kind: 'component', id: 'my_int', operation: 'update' }],
    restartRequired: true
  });
  const sent = new Map(parseTar(uploaded!).map((entry) => [entry.path, entry.bytes]));
  const manifest = sent.get('manifest')?.toString('utf8') ?? '';
  assert.doesNotMatch(manifest, /legacy\.py/);
  assert.equal(sent.get('files/a.py')?.toString('utf8'), 'new');
  assert.deepEqual(await readLock(cwd), { component: ['my_int'] });
  // No reload or restart command went over the websocket.
  assert.equal(
    store.events.filter((event) => event.includes('reload') || event.includes('restart')).length,
    0
  );
});

test('a component delete blocked by an integration entry fails the whole push', async () => {
  const { run, cwd, ssh, ha } = await setup();
  const live = remoteComponent({ 'a.py': 'x' });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  ha.results['config_entries/get'] = [{ domain: 'my_int', entry_id: '01ENTRY', title: 'My int' }];
  await writeLock(cwd, { component: ['my_int'] });
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /conflict/);
  assert.match(result.stderr, /my_int/);
  assert.equal(ssh.calls.filter((call) => call.input !== undefined).length, 0);
});
