import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { manifestHash } from '../src/components.ts';
import type { ContextDefinition } from '../src/contexts.ts';
import { normalizeHelper, type HelperDomain } from '../src/helpers.ts';
import { parseTar, tarBytes } from '../src/tar.ts';
import { sha256 } from '../src/util.ts';
import {
  FakeFetch,
  FakeHa,
  FakeKeychain,
  FakeSsh,
  hactl,
  haFixtures,
  jsonResponse,
  tempDir
} from './helpers.ts';

const fixtures = await haFixtures();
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

/** HA renames every step's `service` key to `action`, but never inside payload keys. */
function renameServiceAsHa(value: unknown): unknown {
  const skip = new Set(['data', 'data_template', 'target', 'variables', 'event_data', 'fields']);
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      return v.map(walk);
    }
    if (typeof v !== 'object' || v === null) {
      return v;
    }
    const input = v as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(input).map(([key, item]) => [
        key === 'service' && !Object.hasOwn(input, 'action') ? 'action' : key,
        skip.has(key) ? item : walk(item)
      ])
    );
  };
  return walk(value);
}

/** HA stores a posted automation or scene with an `id` and plural section keys; automation and script steps' `service` keys become `action`. */
function saveAsHa(kind: string, id: string, body: unknown): Record<string, unknown> {
  const raw = body as Record<string, unknown>;
  if (kind === 'scene') {
    return { id, ...raw };
  }
  const input = renameServiceAsHa(raw) as Record<string, unknown>;
  if (kind === 'script') {
    return input;
  }
  const stored: Record<string, unknown> = { id };
  const plural: Record<string, string> = {
    trigger: 'triggers',
    condition: 'conditions',
    action: 'actions'
  };
  for (const [key, value] of Object.entries(input)) {
    stored[plural[key] ?? key] = value;
  }
  return stored;
}

interface DashboardEntry {
  url_path: string;
  id?: string;
  title: string;
  icon?: string;
  require_admin?: boolean;
  show_in_sidebar?: boolean;
  mode: string;
}

interface Store {
  /** Editor configs keyed `kind:id`. */
  configs: Map<string, unknown>;
  /** Helpers keyed `domain.itemId`, stored items including `id`. */
  helpers: Map<string, Record<string, unknown>>;
  registry: Record<string, unknown>[];
  states: Record<string, unknown>[];
  dashboards: DashboardEntry[];
  bodies: Map<string, unknown>;
  /** Command names (REST urls or ws commands) in the order HA saw them. */
  events: string[];
}

/** A FakeFetch answering /api/config/<kind>/config/<id> from a Map, normalizing like HA on POST. */
function configApi(store: Store): FakeFetch {
  const fetch = new FakeFetch();
  fetch.respond = ({ url, init }) => {
    const match = /\/api\/config\/(automation|script|scene)\/config\/(.+)$/.exec(url);
    if (match === null) {
      return url.endsWith('/api/config')
        ? jsonResponse({ version: '2026.12.0', state: 'RUNNING', components: [] })
        : jsonResponse({ message: 'not found' }, 404);
    }
    const [, kind = '', id = ''] = match;
    const key = `${kind}:${id}`;
    const method = init?.method ?? 'GET';
    store.events.push(`${method} ${key}`);
    if (method === 'POST') {
      if (id === 'fails') {
        return jsonResponse({ message: 'invalid config' }, 500);
      }
      store.configs.set(key, saveAsHa(kind, id, JSON.parse(String(init?.body))));
      return jsonResponse({ result: 'ok' });
    }
    if (method === 'DELETE') {
      store.configs.delete(key);
      return jsonResponse({ result: 'ok' });
    }
    return store.configs.has(key)
      ? jsonResponse(store.configs.get(key))
      : jsonResponse({ message: 'Resource not found' }, 404);
  };
  return fetch;
}

const slug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9_]/g, '_');

/** FakeHa side-effects for the helper storage commands and the lovelace dashboard API. */
function wireStore(ha: FakeHa, store: Store): void {
  ha.onCommand = (command, message) => {
    delete ha.failures[command];
    store.events.push(`ws ${command}`);
    if (command === 'config/entity_registry/list') {
      ha.results[command] = store.registry;
      return;
    }
    if (command === 'get_states') {
      ha.results[command] = store.states;
      return;
    }
    const helper = /^([a-z_]+)\/(list|create|update|delete)$/.exec(command);
    if (helper !== null) {
      const [, domain = '', op = ''] = helper;
      const keyFor = (itemId: string) => `${domain}.${itemId}`;
      if (op === 'list') {
        ha.results[command] = [...store.helpers.entries()]
          .filter(([key]) => key.startsWith(`${domain}.`))
          .map(([, item]) => item);
        return;
      }
      if (op === 'create') {
        const fields = { ...(message as Record<string, unknown>) };
        delete fields['id'];
        delete fields['type'];
        const itemId = slug(String(fields['name']));
        const stored = normalizeHelper(domain as HelperDomain, itemId, fields);
        store.helpers.set(keyFor(itemId), { id: itemId, ...stored });
        store.registry.push({
          entity_id: `${domain}.${itemId}`,
          unique_id: itemId,
          platform: domain,
          name: null,
          original_name: fields['name']
        });
        ha.results[command] = { id: itemId, ...stored };
        return;
      }
      const itemId = String(message?.[`${domain}_id`] ?? '');
      if (op === 'update') {
        const fields = { ...(message as Record<string, unknown>) };
        delete fields['id'];
        delete fields['type'];
        delete fields[`${domain}_id`];
        const stored = normalizeHelper(domain as HelperDomain, itemId, fields);
        store.helpers.set(keyFor(itemId), { id: itemId, ...stored });
        ha.results[command] = null;
        return;
      }
      store.helpers.delete(keyFor(itemId));
      ha.results[command] = null;
      return;
    }
    if (command === 'get_config') {
      ha.results[command] = { recovery_mode: false };
      return;
    }
    if (command === 'get_panels') {
      ha.results[command] = Object.fromEntries(store.dashboards.map((dash) => [dash.url_path, {}]));
      return;
    }
    if (command === 'lovelace/dashboards/list') {
      ha.results[command] = store.dashboards.map(
        ({ url_path, id, title, icon, require_admin, show_in_sidebar, mode }) => ({
          url_path,
          id,
          title,
          icon,
          require_admin,
          show_in_sidebar,
          mode
        })
      );
      return;
    }
    if (command === 'lovelace/dashboards/create') {
      const entry: DashboardEntry = {
        url_path: String(message?.['url_path'] ?? ''),
        id: String(message?.['url_path'] ?? '').replaceAll('-', '_'),
        title: String(message?.['title'] ?? ''),
        mode: 'storage',
        ...(message?.['icon'] !== undefined ? { icon: String(message['icon']) } : {}),
        require_admin: message?.['require_admin'] === true,
        show_in_sidebar: message?.['show_in_sidebar'] !== false
      };
      store.dashboards.push(entry);
      ha.results[command] = entry;
      return;
    }
    if (command === 'lovelace/dashboards/update') {
      const entry = store.dashboards.find((dash) => dash.id === message?.['dashboard_id']);
      if (entry === undefined) {
        ha.failures[command] = { code: 'not_found', message: 'No item' };
        return;
      }
      if (message?.['title'] !== undefined) entry.title = String(message['title']);
      if (message?.['icon'] !== undefined) {
        if (message['icon'] === null) delete entry.icon;
        else entry.icon = String(message['icon']);
      }
      if (message?.['require_admin'] !== undefined)
        entry.require_admin = message['require_admin'] === true;
      if (message?.['show_in_sidebar'] !== undefined)
        entry.show_in_sidebar = message['show_in_sidebar'] === true;
      ha.results[command] = entry;
      return;
    }
    if (command === 'lovelace/dashboards/delete') {
      const index = store.dashboards.findIndex((dash) => dash.id === message?.['dashboard_id']);
      if (index < 0) {
        ha.failures[command] = { code: 'not_found', message: 'No item' };
        return;
      }
      store.dashboards.splice(index, 1);
      ha.results[command] = null;
      return;
    }
    if (command === 'lovelace/config') {
      const urlPath = String(message?.['url_path'] ?? '');
      if (store.bodies.has(urlPath)) {
        ha.results[command] = store.bodies.get(urlPath);
      } else {
        ha.failures[command] = { code: 'config_not_found', message: 'No config found.' };
      }
      return;
    }
    if (command === 'lovelace/config/save') {
      store.bodies.set(String(message?.['url_path'] ?? ''), message?.['config']);
      ha.results[command] = null;
      return;
    }
    if (command === 'lovelace/config/delete') {
      store.bodies.delete(String(message?.['url_path'] ?? ''));
      ha.results[command] = null;
      return;
    }
  };
}

interface RemoteComponent {
  readonly hash: string;
  readonly manifestOut: string;
  readonly archive: Buffer;
}

function remoteComponent(files: Record<string, string>): RemoteComponent {
  const records = Object.entries(files).map(([path, content]) => ({
    path,
    size: Buffer.byteLength(content),
    sha256: sha256(content)
  }));
  return {
    hash: manifestHash(records),
    manifestOut: `root /config\n${records
      .map((r) => `${r.sha256} ${r.size} ${r.path}`)
      .join('\n')}\n`,
    archive: tarBytes(
      Object.entries(files).map(([path, content]) => ({ path, bytes: Buffer.from(content) }))
    )
  };
}

/** Answers the manifest calls (text ssh) from the queue; the tree export is a binary call. */
const answerManifests = (
  ssh: FakeSsh,
  ...answers: Partial<{ code: number; stdout: string; stderr: string }>[]
) => {
  const queue = [...answers];
  ssh.respond = () => queue.shift() ?? {};
};

const remoteContext: ContextDefinition = {
  name: 'home',
  url: 'https://ha.example',
  install: { type: 'docker', container: 'ha' },
  ssh: 'lex@host'
};

async function setup(store?: Partial<Store>) {
  const home = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'contexts.json'), JSON.stringify({ contexts: [remoteContext] }));
  await writeFile(join(folder, 'config.json'), JSON.stringify({ context: 'home' }));
  const keychain = new FakeKeychain();
  const ha = new FakeHa();
  keychain.tokens.set('home', ha.token);
  ha.results = { ...fixtures };
  const ssh = new FakeSsh();
  const cwd = await tempDir();

  const data: Store = {
    configs: store?.configs ?? new Map<string, unknown>(),
    helpers: store?.helpers ?? new Map<string, Record<string, unknown>>(),
    registry: store?.registry ?? [
      ...(fixtures['config/entity_registry/list'] as Record<string, unknown>[])
    ],
    states: store?.states ?? [...(fixtures['get_states'] as Record<string, unknown>[])],
    dashboards: store?.dashboards ?? [],
    bodies: store?.bodies ?? new Map<string, unknown>(),
    events: []
  };
  wireStore(ha, data);
  const fetch = configApi(data);

  const run = (args: readonly string[], stdin?: string) =>
    hactl(args, {
      home,
      cwd,
      keychain,
      ha,
      fetch,
      ssh,
      now,
      ...(stdin === undefined ? {} : { stdin })
    });
  return { run, ha, fetch, ssh, cwd, home, store: data };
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

test('an invalid id inside a kind folder fails config_error', async () => {
  const { run, cwd } = await setup();
  await mkdir(join(cwd, 'helpers'), { recursive: true });
  await writeFile(join(cwd, 'helpers', 'guest_mode.yaml'), 'name: Guest\n');
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /config_error/);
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
  const { run, cwd } = await setup({ configs });
  const result = await run(['sync', 'pull', 'automation', 'evening_lights']);
  assert.equal(result.exitCode, 0, result.stderr);
  const file = await readFile(join(cwd, 'automations', 'evening_lights.yaml'), 'utf8');
  assert.match(file, /alias: Evening\n/);
  assert.match(file, /triggers:/);
  assert.deepEqual(await readLock(cwd), { automation: ['evening_lights'] });
});

test('sync pull of an item HA does not have fails and writes nothing', async () => {
  const { run, cwd } = await setup();
  const result = await run(['sync', 'pull', 'automation', 'ghost']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^not_found:/);
  assert.deepEqual(await readdir(cwd), []);
});

test('sync pull helper writes its settings file', async () => {
  const helpers = new Map<string, Record<string, unknown>>([
    ['input_boolean.guest_mode', { id: 'guest_mode', name: 'Guest mode', icon: 'mdi:account' }]
  ]);
  const { run, cwd } = await setup({ helpers });
  const result = await run(['sync', 'pull', 'helper', 'input_boolean.guest_mode']);
  assert.equal(result.exitCode, 0, result.stderr);
  const file = await readFile(join(cwd, 'helpers', 'input_boolean.guest_mode.yaml'), 'utf8');
  assert.match(file, /name: Guest mode\n/);
  assert.deepEqual(await readLock(cwd), { helper: ['input_boolean.guest_mode'] });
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

// --- pull all ---

test('sync pull refreshes locked files and removes items HA no longer has', async () => {
  const configs = new Map<string, unknown>([
    ['script:wake_up', saveAsHa('script', 'wake_up', { ...scriptConfig, alias: 'Edited' })]
  ]);
  const { run, cwd } = await setup({ configs });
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
  const { run, cwd, store } = await setup({ configs });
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
  const { run, cwd, store } = await setup({ configs });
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
  const { run, cwd, store } = await setup({ configs });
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
  const { run, cwd, store } = await setup({ configs });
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
  const { run, cwd, store } = await setup({ configs });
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
  const { run, cwd, store } = await setup();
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

test('push runs creates in kind order and deletes in reverse', async () => {
  const configs = new Map<string, unknown>([
    ['script:old_script', saveAsHa('script', 'old_script', scriptConfig)],
    ['scene:old_scene', saveAsHa('scene', 'old_scene', { name: 'Old', entities: {} })]
  ]);
  const { run, cwd, store } = await setup({ configs });
  await mkdir(join(cwd, 'helpers'), { recursive: true });
  await writeFile(join(cwd, 'helpers', 'input_boolean.gate.yaml'), 'name: Gate\n');
  await mkdir(join(cwd, 'scripts'), { recursive: true });
  await writeFile(join(cwd, 'scripts', 's.yaml'), 'alias: S\nsequence: []\n');
  await mkdir(join(cwd, 'scenes'), { recursive: true });
  await writeFile(join(cwd, 'scenes', 'c.yaml'), 'name: C\nentities: {}\n');
  await mkdir(join(cwd, 'automations'), { recursive: true });
  await writeFile(join(cwd, 'automations', 'a.yaml'), 'alias: A\ntrigger: []\naction: []\n');
  await writeLock(cwd, { scene: ['old_scene'], script: ['old_script'] });
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  const writes = store.events.filter(
    (event) =>
      event === 'ws input_boolean/create' ||
      event.startsWith('POST ') ||
      event.startsWith('DELETE ')
  );
  assert.deepEqual(writes, [
    'ws input_boolean/create',
    'POST script:s',
    'POST scene:c',
    'POST automation:a',
    'DELETE scene:old_scene',
    'DELETE script:old_script'
  ]);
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
    return { code: 0, stdout: Buffer.from('moved a.py\nremoved legacy.py\n') };
  };
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    operations: [{ kind: 'component', id: 'my_int', operation: 'update' }],
    restartRequired: true
  });
  const sent = new Map(parseTar(uploaded!).map((entry) => [entry.path, entry.bytes]));
  assert.equal(sent.get('remove')?.toString('utf8'), 'legacy.py\n');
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
