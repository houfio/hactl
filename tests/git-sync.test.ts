import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { configHash } from '../src/apply/store.ts';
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

const sceneConfig = {
  name: 'Party',
  entities: { 'light.kitchen': { state: 'on' } }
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
  JSON.parse(await readFile(lockPath(cwd), 'utf8')) as Record<string, Record<string, string>>;
const writeLock = (cwd: string, lock: Record<string, unknown>) =>
  writeFile(lockPath(cwd), JSON.stringify(lock));
/** The lock's managed ids per kind, plus a shape check on the hashes. */
const lockedIds = (lock: Record<string, Record<string, string>>, kind: string): string[] => {
  for (const hash of Object.values(lock[kind] ?? {})) {
    assert.match(hash, /^[0-9a-f]{64}$/);
  }
  return Object.keys(lock[kind] ?? {}).sort();
};
const someHash = '0'.repeat(64);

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
  await writeLock(cwd, {});
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { operations: [], restartRequired: false });
});

// --- lock file ---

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

test('a push without a lock or item files fails config_error without contacting HA', async () => {
  const { run, cwd, ha, fetch } = await setup();
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^config_error: no hactl-lock\.json here/);
  assert.match(result.stderr, /hactl sync pull <kind> <id>/);
  await assert.rejects(readFile(lockPath(cwd), 'utf8'), { code: 'ENOENT' });
  assert.equal(ha.urls.length, 0);
  assert.equal(fetch.requests.length, 0);
});

test('a malformed lock fails config_error without contacting HA', async () => {
  const { run, cwd, ha, fetch } = await setup();
  /* eslint-disable no-await-in-loop -- Each malformed lock is checked on its own. */
  for (const body of [
    'not json',
    '{"snapshot": ["x"]}',
    '{"automation": ["a", "a"]}',
    '{"automation": "a"}',
    `{"automation": {"a b": "${someHash}"}}`,
    `{"automation": {"a": "deadbeef"}}`,
    `{"helper": {"input_boolean": "${someHash}"}}`
  ]) {
    await writeFile(lockPath(cwd), body);
    const result = await run(['sync', 'push']);
    assert.equal(result.exitCode, 1, body);
    assert.match(result.stderr, /^config_error: hactl-lock\.json/, body);
  }
  /* eslint-enable no-await-in-loop */
  assert.equal(ha.urls.length, 0);
  assert.equal(fetch.requests.length, 0);
});

// --- pull one ---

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
    automation: { evening_lights: configHash(form) }
  });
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
  assert.deepEqual(await readLock(cwd), { component: { my_int: live.hash } });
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
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    pulled: [{ kind: 'script', id: 'wake_up' }],
    removed: [{ kind: 'helper', id: 'input_boolean.guest_mode' }],
    skipped: []
  });
  const file = await readFile(join(cwd, 'scripts', 'wake_up.yaml'), 'utf8');
  assert.match(file, /alias: Edited\n/);
  // The gone helper's file and lock entry are removed.
  assert.deepEqual(await readdir(join(cwd, 'helpers')), []);
  // The unmanaged dashboard file is left untouched.
  assert.match(await readFile(join(cwd, 'dashboards', 'keep-board.yaml'), 'utf8'), /title: Keep/);
  assert.deepEqual(await readLock(cwd), { script: { wake_up: configHash(edited) } });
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
  assert.deepEqual(lockedIds(await readLock(cwd), 'script'), ['wake_up']);
});

test('push updates a locked file and takes over a live id for an unlocked one', async () => {
  const liveEvening = saveAsHa('automation', 'evening', { ...automationConfig, alias: 'Old' });
  const configs = new Map<string, unknown>([
    ['automation:evening', liveEvening],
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
  await writeLock(cwd, { automation: { evening: configHash(liveEvening) } });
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
  const lock = await readLock(cwd);
  assert.deepEqual(lockedIds(lock, 'automation'), ['evening']);
  assert.deepEqual(lockedIds(lock, 'script'), ['take_over']);
});

test('push deletes a locked id whose file is gone', async () => {
  const form = saveAsHa('automation', 'evening', automationConfig);
  const configs = new Map<string, unknown>([['automation:evening', form]]);
  const { run, cwd, store } = await setup(configs);
  await writeLock(cwd, { automation: { evening: configHash(form) } });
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
  await writeLock(cwd, { automation: { evening_lights: someHash } });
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
  const liveEvening = saveAsHa('automation', 'evening', { ...automationConfig, alias: 'Old' });
  const configs = new Map<string, unknown>([['automation:evening', liveEvening]]);
  const { run, cwd, store } = await setup(configs);
  await mkdir(join(cwd, 'automations'), { recursive: true });
  await writeFile(
    join(cwd, 'automations', 'evening.yaml'),
    'alias: Evening\ntriggers: []\nactions: []\n'
  );
  await mkdir(join(cwd, 'scripts'), { recursive: true });
  await writeFile(join(cwd, 'scripts', 'wake_up.yaml'), 'alias: Wake up\nsequence: []\n');
  await writeLock(cwd, { automation: { evening: configHash(liveEvening) } });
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
  const lock = await readLock(cwd);
  assert.deepEqual(lockedIds(lock, 'automation'), ['guest']);
  assert.deepEqual(lockedIds(lock, 'helper'), ['input_boolean.guest_mode']);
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

/** A workspace with two helper changes and an automation whose actions HA rejects. */
async function invalidAutomationWorkspace(
  cwd: string,
  store: { configValidation: Record<string, unknown> }
): Promise<void> {
  store.configValidation['actions'] = {
    valid: false,
    error: "not a valid option at '[0].repeat.alias'",
    errors: [{ message: 'not a valid option', path: [0, 'repeat', 'alias'] }]
  };
  await mkdir(join(cwd, 'helpers'), { recursive: true });
  await writeFile(join(cwd, 'helpers', 'input_boolean.guest_mode.yaml'), 'name: Guest mode\n');
  await writeFile(
    join(cwd, 'helpers', 'input_number.level.yaml'),
    'name: Level\nmin: 0\nmax: 10\n'
  );
  await mkdir(join(cwd, 'automations'), { recursive: true });
  await writeFile(
    join(cwd, 'automations', 'bad.yaml'),
    'alias: Bad\nactions:\n  - repeat:\n      count: 2\n      sequence: []\n      alias: Misplaced\n'
  );
  await writeLock(cwd, {});
}

test('push fails config_invalid on an invalid automation before writing anything', async () => {
  const { run, cwd, store } = await setup();
  await invalidAutomationWorkspace(cwd, store);
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(
    result.stderr,
    /^config_invalid: automation "bad" is invalid: actions\[0\]\.repeat\.alias: not a valid option/
  );
  // Nothing was written and the lock is untouched.
  assert.equal(
    store.events.filter(
      (event) => event.startsWith('POST') || /\/(create|update|delete)$/.test(event)
    ).length,
    0
  );
  assert.equal(store.helpers.size, 0);
  assert.deepEqual(await readLock(cwd), {});
});

test('push --dry-run lists the automation validation errors', async () => {
  const { run, cwd, store } = await setup();
  await invalidAutomationWorkspace(cwd, store);
  const result = await run(['sync', 'push', '--dry-run']);
  assert.equal(result.exitCode, 0, result.stderr);
  const preview = result.json() as Record<string, unknown>[];
  const automation = preview.find((entry) => entry['kind'] === 'automation');
  assert.deepEqual(automation?.['errors'], [
    { path: 'actions[0].repeat.alias', message: 'not a valid option' }
  ]);
  const helper = preview.find((entry) => entry['kind'] === 'helper');
  assert.ok(helper !== undefined);
  assert.equal('errors' in helper, false);
  assert.equal(store.events.filter((event) => event.startsWith('POST')).length, 0);
  assert.deepEqual(await readLock(cwd), {});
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
  assert.deepEqual(lockedIds(await readLock(cwd), 'script'), ['a_first']);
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
  assert.deepEqual(await readLock(cwd), { component: { my_int: desired.hash } });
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
  await writeLock(cwd, { component: { my_int: live.hash } });
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /conflict/);
  assert.match(result.stderr, /my_int/);
  assert.equal(ssh.calls.filter((call) => call.input !== undefined).length, 0);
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
  assert.deepEqual(await readLock(cwd), { script: { wake_up: configHash(edited) } });
});

test('sync pull lists locally edited files in skipped', async () => {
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
  assert.deepEqual(result.json(), {
    pulled: [],
    removed: [],
    skipped: [
      { kind: 'automation', id: 'evening' },
      { kind: 'script', id: 'wake_up' }
    ]
  });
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
  assert.deepEqual(result.json(), {
    pulled: [{ kind: 'automation', id: 'evening' }],
    removed: [],
    skipped: []
  });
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
  assert.deepEqual(result.json(), {
    pulled: [{ kind: 'script', id: 'wake_up' }],
    removed: [],
    skipped: []
  });
  assert.match(await readFile(file, 'utf8'), /alias: Edited in HA\n/);
  assert.deepEqual(await readLock(cwd), { script: { wake_up: configHash(edited) } });
});

test('push refuses to write over an automation edited in the UI', async () => {
  const configs = new Map<string, unknown>([
    ['automation:evening', saveAsHa('automation', 'evening', automationConfig)]
  ]);
  const { run, cwd, store } = await setup(configs);
  await run(['sync', 'pull', 'automation', 'evening']);
  store.configs.set(
    'automation:evening',
    saveAsHa('automation', 'evening', { ...automationConfig, alias: 'Edited in HA' })
  );
  const file = join(cwd, 'automations', 'evening.yaml');
  await writeFile(file, 'alias: Edited locally\ntrigger: []\naction: []\n');
  const lockBefore = await readFile(lockPath(cwd), 'utf8');
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /conflict/);
  assert.match(result.stderr, /automation "evening"/);
  assert.match(result.stderr, /--force/);
  // Nothing changed in HA, the file, or the lock.
  assert.equal(
    (store.configs.get('automation:evening') as Record<string, unknown>)['alias'],
    'Edited in HA'
  );
  assert.equal(await readFile(file, 'utf8'), 'alias: Edited locally\ntrigger: []\naction: []\n');
  assert.equal(await readFile(lockPath(cwd), 'utf8'), lockBefore);
});

test('push refuses to delete a script edited in the UI', async () => {
  const configs = new Map<string, unknown>([
    ['script:wake_up', saveAsHa('script', 'wake_up', scriptConfig)]
  ]);
  const { run, cwd, store } = await setup(configs);
  await run(['sync', 'pull', 'script', 'wake_up']);
  store.configs.set(
    'script:wake_up',
    saveAsHa('script', 'wake_up', { ...scriptConfig, alias: 'Edited in HA' })
  );
  await rm(join(cwd, 'scripts', 'wake_up.yaml'));
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /conflict/);
  assert.match(result.stderr, /script "wake_up"/);
  assert.ok(store.configs.has('script:wake_up'));
  assert.deepEqual(lockedIds(await readLock(cwd), 'script'), ['wake_up']);
});

test('push refuses to re-create a helper deleted in the UI', async () => {
  const { run, cwd, store } = await setup();
  store.helpers.set('input_boolean.guest_mode', {
    id: 'guest_mode',
    domain: 'input_boolean',
    settings: { id: 'guest_mode', name: 'Guest mode' }
  });
  await run(['sync', 'pull', 'helper', 'input_boolean.guest_mode']);
  store.helpers.delete('input_boolean.guest_mode');
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /conflict/);
  assert.match(result.stderr, /helper "input_boolean.guest_mode"/);
  assert.equal(store.helpers.has('input_boolean.guest_mode'), false);
  assert.deepEqual(lockedIds(await readLock(cwd), 'helper'), ['input_boolean.guest_mode']);
});

test('push --force writes over an automation edited in the UI', async () => {
  const configs = new Map<string, unknown>([
    ['automation:evening', saveAsHa('automation', 'evening', automationConfig)]
  ]);
  const { run, cwd, store } = await setup(configs);
  await run(['sync', 'pull', 'automation', 'evening']);
  store.configs.set(
    'automation:evening',
    saveAsHa('automation', 'evening', { ...automationConfig, alias: 'Edited in HA' })
  );
  await writeFile(
    join(cwd, 'automations', 'evening.yaml'),
    'alias: Edited locally\ntrigger: []\naction: []\n'
  );
  const result = await run(['sync', 'push', '--force']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    operations: [{ kind: 'automation', id: 'evening', operation: 'update' }],
    restartRequired: false
  });
  assert.equal(
    (store.configs.get('automation:evening') as Record<string, unknown>)['alias'],
    'Edited locally'
  );
  const lock = await readLock(cwd);
  assert.deepEqual(lockedIds(lock, 'automation'), ['evening']);
});

test('a same edit on both sides stays a noop and re-locks the new hash', async () => {
  const configs = new Map<string, unknown>([
    ['automation:evening', saveAsHa('automation', 'evening', automationConfig)]
  ]);
  const { run, cwd, store } = await setup(configs);
  await run(['sync', 'pull', 'automation', 'evening']);
  const same = saveAsHa('automation', 'evening', { ...automationConfig, alias: 'Both' });
  store.configs.set('automation:evening', same);
  await writeFile(
    join(cwd, 'automations', 'evening.yaml'),
    'alias: Both\ntrigger:\n  - platform: state\n    entity_id: light.kitchen\naction:\n  - action: light.turn_on\n    target:\n      entity_id: light.kitchen\n'
  );
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { operations: [], restartRequired: false });
  // The lock now records the shared state, so a later push does not flag it.
  const lock = await readLock(cwd);
  assert.deepEqual(lock['automation']?.['evening'], configHash(same));
});

test('push --dry-run marks a conflicting operation with conflict: true', async () => {
  const configs = new Map<string, unknown>([
    ['automation:evening', saveAsHa('automation', 'evening', automationConfig)]
  ]);
  const { run, cwd, store } = await setup(configs);
  await run(['sync', 'pull', 'automation', 'evening']);
  store.configs.set(
    'automation:evening',
    saveAsHa('automation', 'evening', { ...automationConfig, alias: 'Edited in HA' })
  );
  await writeFile(
    join(cwd, 'automations', 'evening.yaml'),
    'alias: Edited locally\ntrigger: []\naction: []\n'
  );
  const result = await run(['sync', 'push', '--dry-run']);
  assert.equal(result.exitCode, 0, result.stderr);
  const preview = result.json() as Record<string, unknown>[];
  assert.equal(preview.length, 1);
  assert.equal(preview[0]!['conflict'], true);
  assert.equal(preview[0]!['operation'], 'update');
  // Nothing changed: no writes, no lock rewrite.
  assert.equal(store.events.filter((event) => event.startsWith('POST')).length, 0);
});

test('hactl sync --help explains lock hashes, conflicts and --force', async () => {
  const { run } = await setup();
  const result = await run(['sync', '--help']);
  assert.equal(result.exitCode, 0, result.stderr);
  for (const needle of ['hactl-lock.json', 'sha256', 'conflict', '--force', '.hactl.json']) {
    assert.match(result.stdout, new RegExp(needle.replaceAll('.', '\\.')), needle);
  }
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
  assert.deepEqual(pushed.json(), { operations: [], restartRequired: false });
  const pulled = await run(['sync', 'pull']);
  assert.equal(pulled.exitCode, 0, pulled.stderr);
  assert.deepEqual(pulled.json(), {
    pulled: [
      { kind: 'automation', id: 'evening' },
      { kind: 'script', id: 'wake_up' },
      { kind: 'scene', id: 'party' },
      { kind: 'helper', id: 'input_boolean.guest_mode' },
      { kind: 'dashboard', id: 'board' },
      { kind: 'component', id: 'my_int' }
    ],
    removed: [],
    skipped: []
  });
  // The second pull matched the manifest, so the tree was fetched only once.
  assert.equal(ssh.calls.filter((call) => call.command.includes('tar -cf -')).length, 1);
});
