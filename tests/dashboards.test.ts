import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { configHash } from '../src/config-store.ts';
import { UsageError } from '../src/errors.ts';
import { parseYamlMapping } from '../src/input.ts';
import { FakeHa, FakeKeychain, FakeSsh, haFixtures, hactl, tempDir } from './helpers.ts';

const fixtures = await haFixtures();
const now = new Date('2026-01-01T09:00:00.000Z');

const sampleDashboard = {
  title: 'Energy',
  views: [
    {
      title: 'Overview',
      cards: [
        { type: 'entities', entities: ['light.kitchen'], entity_id: 'light.kitchen' },
        { type: 'custom:my-card', unknown_option: 42 }
      ]
    }
  ]
};

interface DashboardEntry {
  url_path: string;
  id?: string;
  title: string;
  icon?: string;
  require_admin?: boolean;
  show_in_sidebar?: boolean;
  mode: 'storage' | 'yaml';
}

interface DashboardState {
  dashboards: DashboardEntry[];
  panels?: Record<string, unknown> | undefined;
  bodies: Map<string, unknown>;
  recoveryMode: boolean;
  listUnknown?: boolean | undefined;
  readError?: { code: string; message: string } | undefined;
  saveError?: { code: string; message: string } | undefined;
  onSave?: ((urlPath: string, config: unknown) => void) | undefined;
  onConfigRead?: ((urlPath: string, count: number) => void) | undefined;
}

const panelsOf = (store: DashboardState): Record<string, unknown> =>
  store.panels ?? {
    'media-browser': {},
    map: {},
    ...Object.fromEntries(store.dashboards.map((d) => [d.url_path, {}]))
  };

/** The file form `apply dashboard --file` takes and `get dashboards <path>` prints. */
const dashboardForm = (entry: DashboardEntry, body: unknown) => ({
  title: entry.title ?? null,
  icon: entry.icon ?? null,
  sidebar: entry.show_in_sidebar ?? true,
  requireAdmin: entry.require_admin ?? false,
  ...(body === null || body === undefined ? {} : { config: body })
});

const dashboardHash = (entry: DashboardEntry, body: unknown): string =>
  configHash(dashboardForm(entry, body));

async function setup(initial?: Partial<DashboardState>) {
  const home = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, 'contexts.json'),
    JSON.stringify({
      contexts: [{ name: 'home', url: 'https://ha.example', install: { type: 'haos' } }]
    })
  );
  await writeFile(join(folder, 'config.json'), JSON.stringify({ context: 'home' }));
  const stateDir = await tempDir();
  const keychain = new FakeKeychain();
  const ha = new FakeHa();
  const ssh = new FakeSsh();
  keychain.tokens.set('home', ha.token);
  ha.results = { ...fixtures };

  const store: DashboardState = {
    dashboards: initial?.dashboards ?? [
      {
        url_path: 'energy-overview',
        id: 'energy_overview',
        title: 'Energy',
        icon: 'mdi:lightning-bolt',
        mode: 'storage'
      },
      { url_path: 'alpha-yaml', title: 'Alpha YAML', mode: 'yaml' },
      { url_path: 'empty-board', id: 'empty_board', title: 'Empty', mode: 'storage' }
    ],
    panels: initial?.panels,
    bodies:
      initial?.bodies ??
      new Map<string, unknown>([
        ['energy-overview', structuredClone(sampleDashboard)],
        ['alpha-yaml', { title: 'Alpha', views: [] }]
      ]),
    recoveryMode: initial?.recoveryMode ?? false,
    listUnknown: initial?.listUnknown ?? false,
    readError: initial?.readError,
    saveError: initial?.saveError,
    onSave: initial?.onSave,
    onConfigRead: initial?.onConfigRead
  };

  let configReads = 0;
  ha.onCommand = (command, message) => {
    delete ha.failures[command];
    if (command === 'get_config') {
      ha.results['get_config'] = { recovery_mode: store.recoveryMode };
    } else if (command === 'get_panels') {
      ha.results['get_panels'] = panelsOf(store);
    } else if (command === 'lovelace/dashboards/list') {
      if (store.listUnknown === true) {
        delete ha.results['lovelace/dashboards/list'];
        return;
      }
      ha.results['lovelace/dashboards/list'] = store.dashboards.map(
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
    } else if (command === 'lovelace/dashboards/create') {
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
      ha.results['lovelace/dashboards/create'] = entry;
    } else if (command === 'lovelace/dashboards/update') {
      const entry = store.dashboards.find((d) => d.id === message?.['dashboard_id']);
      if (entry === undefined) {
        ha.failures['lovelace/dashboards/update'] = { code: 'not_found', message: 'No item' };
      } else {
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
    } else if (command === 'lovelace/dashboards/delete') {
      const index = store.dashboards.findIndex((d) => d.id === message?.['dashboard_id']);
      if (index < 0) {
        ha.failures['lovelace/dashboards/delete'] = { code: 'not_found', message: 'No item' };
      } else {
        store.dashboards.splice(index, 1);
        ha.results['lovelace/dashboards/delete'] = null;
      }
    } else if (command === 'lovelace/config/delete') {
      store.bodies.delete(String(message?.['url_path'] ?? ''));
      ha.results['lovelace/config/delete'] = null;
    } else if (command === 'lovelace/config') {
      configReads++;
      const urlPath = String(message?.['url_path'] ?? '');
      store.onConfigRead?.(urlPath, configReads);
      if (store.readError !== undefined) {
        ha.failures['lovelace/config'] = store.readError;
      } else if (store.bodies.has(urlPath)) {
        ha.results['lovelace/config'] = store.bodies.get(urlPath);
      } else {
        ha.failures['lovelace/config'] = {
          code: 'config_not_found',
          message: 'No config found.'
        };
      }
    } else if (command === 'lovelace/config/save') {
      if (store.saveError !== undefined) {
        ha.failures['lovelace/config/save'] = store.saveError;
      } else {
        const urlPath = String(message?.['url_path'] ?? '');
        const config = message?.['config'];
        if (store.onSave !== undefined) {
          store.onSave(urlPath, config);
        } else {
          store.bodies.set(urlPath, structuredClone(config));
        }
        ha.results['lovelace/config/save'] = null;
      }
    }
  };

  const run = (args: readonly string[], stdin?: string) =>
    hactl(args, {
      home,
      keychain,
      ha,
      ssh,
      env: { XDG_STATE_HOME: stateDir },
      now,
      ...(stdin === undefined ? {} : { stdin })
    });

  return { run, ha, ssh, home, stateDir, store };
}

test('get dashboards lists named dashboards sorted by id without SSH, with --limit and --count', async () => {
  const { run, ssh } = await setup();
  const list = await run(['get', 'dashboards']);
  assert.equal(list.exitCode, 0, list.stderr);
  assert.equal(ssh.calls.length, 0);
  assert.deepEqual(list.json(), [
    { id: 'alpha-yaml', title: 'Alpha YAML', mode: 'yaml' },
    { id: 'empty-board', title: 'Empty', mode: 'storage' },
    { id: 'energy-overview', title: 'Energy', mode: 'storage' }
  ]);

  const limited = await run(['get', 'dashboards', '--limit', '2']);
  assert.equal(limited.exitCode, 0, limited.stderr);
  assert.equal((limited.json() as unknown[]).length, 2);

  const counted = await run(['get', 'dashboards', '--count']);
  assert.equal(counted.exitCode, 0, counted.stderr);
  assert.deepEqual(counted.json(), { count: 3 });
});

test('get dashboards <url-path> reads storage, YAML-mode, no-body and string-body dashboards', async () => {
  const energyBody = {
    title: 'Energy',
    views: [{ cards: [{ type: 'markdown', content: 'Daily energy summary' }] }]
  };
  const { run, store } = await setup({
    dashboards: [
      { url_path: 'energy-overview', title: 'Energy', mode: 'storage' },
      { url_path: 'alpha-yaml', title: 'Alpha', mode: 'yaml' },
      { url_path: 'empty-board', title: 'Empty', mode: 'storage' },
      { url_path: 'string-board', title: 'Raw', mode: 'storage' }
    ],
    bodies: new Map<string, unknown>([
      ['energy-overview', energyBody],
      ['alpha-yaml', { title: 'Alpha', views: [] }],
      ['string-board', 'title: raw string body\nrows: []']
    ])
  });

  const storage = await run(['get', 'dashboards', 'energy-overview']);
  assert.equal(storage.exitCode, 0, storage.stderr);
  assert.deepEqual(storage.json(), {
    id: 'energy-overview',
    title: 'Energy',
    sidebar: true,
    requireAdmin: false,
    mode: 'storage',
    hash: dashboardHash(store.dashboards[0]!, energyBody),
    config: {
      title: 'Energy',
      views: [{ cards: [{ type: 'markdown', content: 'Daily energy summary' }] }]
    }
  });

  const yamlMode = await run(['get', 'dashboards', 'alpha-yaml']);
  assert.equal(yamlMode.exitCode, 0, yamlMode.stderr);
  assert.deepEqual(yamlMode.json(), {
    id: 'alpha-yaml',
    title: 'Alpha',
    sidebar: true,
    requireAdmin: false,
    mode: 'yaml',
    hash: dashboardHash(store.dashboards[1]!, { title: 'Alpha', views: [] }),
    config: { title: 'Alpha', views: [] }
  });

  const absent = await run(['get', 'dashboards', 'empty-board']);
  assert.equal(absent.exitCode, 0, absent.stderr);
  assert.deepEqual(absent.json(), {
    id: 'empty-board',
    title: 'Empty',
    sidebar: true,
    requireAdmin: false,
    mode: 'storage',
    hash: dashboardHash(store.dashboards[2]!, null)
  });

  const rawString = await run(['get', 'dashboards', 'string-board']);
  assert.equal(rawString.exitCode, 0, rawString.stderr);
  assert.deepEqual(rawString.json(), {
    id: 'string-board',
    title: 'Raw',
    sidebar: true,
    requireAdmin: false,
    mode: 'storage',
    hash: dashboardHash(store.dashboards[3]!, store.bodies.get('string-board')),
    config: 'title: raw string body\nrows: []'
  });
});

test('get dashboards <url-path> fails not_found for unlisted paths and never reads the default dashboard', async () => {
  await Promise.all(
    ['lovelace', 'missing-board', ''].map(async (path) => {
      const { run, ha } = await setup();
      const res = await run(['get', 'dashboards', path]);
      assert.equal(res.exitCode, 1);
      assert.match(res.stderr, /^not_found:/);
      assert.equal(
        ha.sent.some((msg) => msg['type'] === 'lovelace/config'),
        false,
        `should not call lovelace/config for unlisted "${path}"`
      );
    })
  );
});

test('recovery mode names itself even when HA unregisters the dashboard commands', async () => {
  const { run } = await setup({ recoveryMode: true, listUnknown: true });
  const list = await run(['get', 'dashboards']);
  assert.equal(list.exitCode, 1);
  assert.match(list.stderr, /^ha_error:.*recovery mode/);
  const single = await run(['get', 'dashboards', 'empty-board']);
  assert.equal(single.exitCode, 1);
  assert.match(single.stderr, /^ha_error:.*recovery mode/);
  const write = await run([
    'apply',
    'dashboard',
    'empty-board',
    '--delete',
    '--if-hash',
    'a'.repeat(64)
  ]);
  assert.equal(write.exitCode, 1);
  assert.match(write.stderr, /^ha_error:.*recovery mode/);
});

test('get dashboards <url-path> refuses recovery mode and does not treat other read errors as absence', async () => {
  const { run, store } = await setup({ recoveryMode: true });
  const rec = await run(['get', 'dashboards', 'empty-board']);
  assert.equal(rec.exitCode, 1);
  assert.match(rec.stderr, /^ha_error:.*recovery mode/);

  store.recoveryMode = false;
  store.readError = { code: 'config_not_found', message: 'Unexpected detail.' };
  const otherMsg = await run(['get', 'dashboards', 'empty-board']);
  assert.equal(otherMsg.exitCode, 1);
  assert.match(otherMsg.stderr, /^ha_error:/);

  store.readError = { code: 'unknown_error', message: 'Storage unavailable' };
  const unavailable = await run(['get', 'dashboards', 'energy-overview']);
  assert.equal(unavailable.exitCode, 1);
  assert.match(unavailable.stderr, /^ha_error:/);

  // YAML-mode config_not_found is also an error, never an omitted config
  store.readError = { code: 'config_not_found', message: 'No config found.' };
  const yamlMissing = await run(['get', 'dashboards', 'alpha-yaml']);
  assert.equal(yamlMissing.exitCode, 1);
  assert.match(yamlMissing.stderr, /^ha_error:/);
});

test('the YAML input parser enforces document, tag, alias, value, depth and size bounds', () => {
  const parse = (text: string) => parseYamlMapping(text, 'input');
  assert.deepEqual(parse('a: 1\nb: [x, {y: z}]'), { a: 1, b: ['x', { y: 'z' }] });
  assert.throws(() => parse('a: 1\n---\nb: 2'), /exactly one YAML document/);
  assert.throws(() => parse('a: 1\na: 2'), /is not valid YAML/);
  assert.throws(() => parse('views: !include views.yaml'), /unsupported YAML syntax/);
  assert.throws(() => parse('a: !!binary eA=='), /disallowed YAML tag/);
  assert.throws(
    () => parse('a: &x [1]\nb: [*x, *x, *x, *x, *x]\n' + 'c: [*x, *x]\n'.repeat(30)),
    UsageError
  );
  assert.throws(() => parse('a: .inf'), /non-JSON number/);
  let deep = 'x';
  for (let i = 0; i < 40; i++) deep = `{ a: ${deep} }`;
  assert.throws(() => parse(`root: ${deep}`), /nesting depth/);
  assert.throws(() => parse('k: ' + 'x'.repeat(1024 * 1024)), /input limit/);
  assert.throws(() => parse('- a\n- b'), /must contain a YAML mapping/);
  assert.throws(() => parse('? [1]: v'), /non-string YAML mapping key/);
  assert.throws(() => parse('a: !secret pass'), UsageError);
});

const dashFile = (meta: Record<string, unknown>, config?: unknown): string =>
  [
    ...Object.entries(meta).map(([key, value]) => `${key}: ${JSON.stringify(value)}`),
    ...(config === undefined ? [] : ['config:', indentYaml(config)])
  ].join('\n') + '\n';

const indentYaml = (value: unknown, pad = '  '): string => {
  if (Array.isArray(value)) {
    return value.length === 0
      ? ' []'
      : '\n' +
          value.map((item) => `${pad}- ${indentYaml(item, pad + '  ').trimStart()}`).join('\n');
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>);
    return entries.length === 0
      ? ' {}'
      : '\n' +
          entries.map(([key, child]) => `${pad}${key}:${indentYaml(child, pad + '  ')}`).join('\n');
  }
  return ` ${JSON.stringify(value)}`;
};

test('apply dashboard --dry-run previews operation, hash, diff and issues without writing', async () => {
  const { run, ha, store } = await setup();
  const file = [
    'title: Updated Energy',
    'icon: null',
    'config:',
    '  views:',
    '    - title: Overview',
    '      cards:',
    '        - type: entities',
    '          entity_id: light.missing_lamp',
    '        - type: custom:my-card',
    '          unknown_option: 42'
  ].join('\n');

  const res = await run(
    ['apply', 'dashboard', 'energy-overview', '--file', '-', '--dry-run'],
    file
  );
  assert.equal(res.exitCode, 0, res.stderr);
  const out = res.json() as Record<string, unknown>;
  assert.equal(out['operation'], 'update');
  assert.equal(out['kind'], 'dashboard');
  assert.equal(out['id'], 'energy-overview');
  assert.equal(out['hash'], dashboardHash(store.dashboards[0]!, sampleDashboard));
  const diff = out['diff'] as { path: string; live?: unknown; local?: unknown }[];
  assert.ok(diff.some((entry) => entry.path === 'title'));
  assert.ok(diff.some((entry) => entry.path === 'icon'));
  assert.deepEqual(out['issues'], [
    { path: 'views[0].cards[0].entity_id', kind: 'entity', reference: 'light.missing_lamp' }
  ]);
  assert.equal(
    ha.sent.some((m) => m['type'] === 'lovelace/config/save'),
    false
  );
});

test('apply dashboard checks card entity and entities references', async () => {
  const { run, store } = await setup();
  const file = [
    'title: Energy',
    'icon: mdi:lightning-bolt',
    'config:',
    '  views:',
    '    - title: Overview',
    '      cards:',
    '        - type: entities',
    '          entity: sensor.missing_one',
    '        - type: entities',
    '          entities:',
    '            - sensor.missing_two',
    '            - entity: sensor.missing_three',
    '        - type: markdown',
    '          entity: "{{ now() }}"',
    '          entities: [all]',
    '        - type: entities',
    '          entity: light.kitchen'
  ].join('\n');

  const res = await run(
    ['apply', 'dashboard', 'energy-overview', '--file', '-', '--dry-run'],
    file
  );
  assert.equal(res.exitCode, 0, res.stderr);
  const out = res.json() as Record<string, unknown>;
  assert.deepEqual(out['issues'], [
    { path: 'views[0].cards[0].entity', kind: 'entity', reference: 'sensor.missing_one' },
    { path: 'views[0].cards[1].entities', kind: 'entity', reference: 'sensor.missing_two' },
    {
      path: 'views[0].cards[1].entities[1].entity',
      kind: 'entity',
      reference: 'sensor.missing_three'
    }
  ]);

  const hash = dashboardHash(store.dashboards[0]!, sampleDashboard);
  const save = await run(
    ['apply', 'dashboard', 'energy-overview', '--file', '-', '--if-hash', hash],
    file
  );
  assert.equal(save.exitCode, 1);
  assert.match(save.stderr, /not_found.*sensor\.missing_one/);

  const allowed = await run(
    [
      'apply',
      'dashboard',
      'energy-overview',
      '--file',
      '-',
      '--if-hash',
      hash,
      '--allow-unknown-refs'
    ],
    file
  );
  assert.equal(allowed.exitCode, 0, allowed.stderr);
});

test('apply dashboard updates meta and body, verified by read-back', async () => {
  const { run, store } = await setup();
  const next = { title: 'New Views', views: [{ title: 'V', cards: [] }] };
  const file = dashFile(
    { title: 'Energy 2', icon: 'mdi:bolt', sidebar: false, requireAdmin: true },
    next
  );
  const res = await run(
    [
      'apply',
      'dashboard',
      'energy-overview',
      '--file',
      '-',
      '--if-hash',
      dashboardHash(store.dashboards[0]!, sampleDashboard)
    ],
    file
  );
  assert.equal(res.exitCode, 0, res.stderr);
  const out = res.json() as Record<string, unknown>;
  assert.equal(out['operation'], 'update');
  assert.equal(out['verified'], true);
  assert.equal(out['hash'], dashboardHash(store.dashboards[0]!, next));
  const entry = store.dashboards[0]!;
  assert.equal(entry.title, 'Energy 2');
  assert.equal(entry.icon, 'mdi:bolt');
  assert.equal(entry.show_in_sidebar, false);
  assert.equal(entry.require_admin, true);
  assert.deepEqual(store.bodies.get('energy-overview'), next);
});

test('a file without config deletes the saved body', async () => {
  const { run, ha, store } = await setup();
  const res = await run(
    [
      'apply',
      'dashboard',
      'energy-overview',
      '--file',
      '-',
      '--if-hash',
      dashboardHash(store.dashboards[0]!, sampleDashboard)
    ],
    dashFile({ title: 'Energy', icon: 'mdi:lightning-bolt' })
  );
  assert.equal(res.exitCode, 0, res.stderr);
  assert.equal(
    ha.sent.some((m) => m['type'] === 'lovelace/config/delete'),
    true
  );
  assert.equal(store.bodies.has('energy-overview'), false);
});

test('a raw string config is written as the body', async () => {
  const { run, store } = await setup();
  const file = ['title: Energy', 'icon: mdi:lightning-bolt', 'config: "raw string body"'].join(
    '\n'
  );
  const res = await run(['apply', 'dashboard', 'energy-overview', '--file', '-'], file);
  assert.equal(res.exitCode, 0, res.stderr);
  assert.equal(store.bodies.get('energy-overview'), 'raw string body');
});

test('apply dashboard enforces guards: stale hash, YAML mode, unknown fields and noop', async () => {
  const { run, ha, store } = await setup();
  const unknownField = await run(
    ['apply', 'dashboard', 'energy-overview', '--file', '-'],
    'bogus: 1\n'
  );
  assert.equal(unknownField.exitCode, -4);
  assert.match(unknownField.stderr, /usage_error.*unknown dashboard field "bogus"/);

  const stale = await run(
    ['apply', 'dashboard', 'energy-overview', '--file', '-', '--if-hash', '0'.repeat(64)],
    'title: New\n'
  );
  assert.equal(stale.exitCode, 1);
  assert.match(stale.stderr, /^conflict:/);

  const yamlRefuse = await run(
    [
      'apply',
      'dashboard',
      'alpha-yaml',
      '--file',
      '-',
      '--if-hash',
      dashboardHash(store.dashboards[1]!, { title: 'Alpha', views: [] })
    ],
    'title: New\n'
  );
  assert.equal(yamlRefuse.exitCode, 1);
  assert.match(yamlRefuse.stderr, /^conflict:.*YAML mode/);

  ha.sent.length = 0;
  const noopFile = [
    '# comment changes do not alter the canonical form',
    'title: Energy',
    'icon: mdi:lightning-bolt',
    'sidebar: true',
    'requireAdmin: false',
    'config:',
    '  title: Energy',
    '  views:',
    '    - title: Overview',
    '      cards:',
    '        - type: entities',
    '          entities: [light.kitchen]',
    '          entity_id: light.kitchen',
    '        - type: custom:my-card',
    '          unknown_option: 42'
  ].join('\n');
  const noop = await run(['apply', 'dashboard', 'energy-overview', '--file', '-'], noopFile);
  assert.equal(noop.exitCode, 0, noop.stderr);
  assert.deepEqual(noop.json(), {
    operation: 'noop',
    kind: 'dashboard',
    id: 'energy-overview',
    hash: dashboardHash(store.dashboards[0]!, sampleDashboard),
    verified: true
  });
  assert.equal(
    ha.sent.some((m) => m['type'] === 'lovelace/config/save'),
    false
  );
});

test('a read-back that differs from what was sent fails ha_error', async () => {
  const { run, store } = await setup();
  store.onSave = () => {
    // Acknowledge save without updating the stored body.
  };
  const res = await run(
    ['apply', 'dashboard', 'energy-overview', '--file', '-'],
    dashFile({ title: 'Energy', icon: 'mdi:lightning-bolt' }, { title: 'Diverged', views: [] })
  );
  assert.equal(res.exitCode, 1);
  assert.match(res.stderr, /^ha_error:.*did not verify/);
});

test('apply dashboard creates a storage dashboard and saves its body', async () => {
  const { run, store } = await setup();
  const created = await run(
    ['apply', 'dashboard', 'wall-panel', '--file', '-'],
    dashFile({ title: 'Wall', icon: 'mdi:tablet' }, { views: [] })
  );
  assert.equal(created.exitCode, 0, created.stderr);
  const out = created.json() as Record<string, unknown>;
  assert.equal(out['operation'], 'create');
  assert.equal(out['id'], 'wall-panel');
  assert.equal(out['verified'], true);
  const entry = store.dashboards.find((d) => d.url_path === 'wall-panel');
  assert.ok(entry !== undefined);
  assert.equal(entry.mode, 'storage');
  assert.equal(entry.icon, 'mdi:tablet');
  assert.equal(entry.title, 'Wall');
  assert.equal(entry.show_in_sidebar, true);
  assert.equal(entry.require_admin, false);
  assert.deepEqual(store.bodies.get('wall-panel'), { views: [] });
});

test('a dashboard create needs a title and a hyphenated path, and a taken panel conflicts', async () => {
  const { run, ha } = await setup();
  const noTitle = await run(
    ['apply', 'dashboard', 'new-board', '--file', '-'],
    'config:\n  views: []\n'
  );
  assert.equal(noTitle.exitCode, -4);
  assert.match(noTitle.stderr, /usage_error.*title/);

  const noHyphen = await run(['apply', 'dashboard', 'newboard', '--file', '-'], 'title: New\n');
  assert.equal(noHyphen.exitCode, -4);
  assert.match(noHyphen.stderr, /usage_error.*hyphen/);

  const clashed = await run(
    ['apply', 'dashboard', 'media-browser', '--file', '-'],
    'title: Clash\n'
  );
  assert.equal(clashed.exitCode, 1);
  assert.match(clashed.stderr, /^conflict:.*panel/);
  assert.equal(
    ha.sent.some((m) => m['type'] === 'lovelace/dashboards/create'),
    false
  );
});

test('a failed body save on create reports the live hash to finish the apply', async () => {
  const { run, store } = await setup({ saveError: { code: 'x', message: 'save blew up' } });
  const res = await run(
    ['apply', 'dashboard', 'wall-panel', '--file', '-'],
    dashFile({ title: 'Wall' }, { views: [] })
  );
  assert.equal(res.exitCode, 1);
  const liveHash = dashboardHash(
    store.dashboards.find((d) => d.url_path === 'wall-panel')!,
    null
  );
  assert.match(
    res.stderr,
    new RegExp(`apply dashboard wall-panel --file <path> --if-hash ${liveHash}`)
  );
});

test('apply dashboard --delete removes the dashboard and verifies', async () => {
  const { run, store } = await setup();
  const res = await run([
    'apply',
    'dashboard',
    'energy-overview',
    '--delete',
    '--if-hash',
    dashboardHash(store.dashboards[0]!, sampleDashboard)
  ]);
  assert.equal(res.exitCode, 0, res.stderr);
  assert.deepEqual(res.json(), {
    operation: 'delete',
    kind: 'dashboard',
    id: 'energy-overview',
    verified: true
  });
  assert.ok(store.dashboards.every((d) => d.url_path !== 'energy-overview'));

  const missing = await run([
    'apply',
    'dashboard',
    'energy-overview',
    '--delete',
    '--if-hash',
    '0'.repeat(64)
  ]);
  assert.equal(missing.exitCode, 1);
  assert.match(missing.stderr, /^not_found:/);
});
