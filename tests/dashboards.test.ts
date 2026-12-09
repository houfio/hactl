import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { configDiff, configHash, writeBackup } from '../src/config-store.ts';
import {
  MAX_DASHBOARD_DEPTH,
  MAX_DASHBOARD_INPUT_BYTES,
  MAX_DASHBOARD_PATCH_OPS,
  applyDashboardPatch,
  parseDashboardPatch,
  parseDashboardYaml
} from '../src/dashboard-body.ts';
import { Secret } from '../src/secret.ts';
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

/** The hashable {meta, body} form of a stored dashboard entry. */
const dashboardData = (entry: DashboardEntry, body: unknown) => ({
  meta: {
    title: entry.title ?? null,
    icon: entry.icon ?? null,
    sidebar: entry.show_in_sidebar ?? true,
    requireAdmin: entry.require_admin ?? false
  },
  body: body ?? null
});

const dashboardHash = (entry: DashboardEntry, body: unknown): string =>
  configHash(dashboardData(entry, body));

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
  const secretBody = {
    title: 'Energy',
    views: [{ cards: [{ type: 'markdown', content: 'https://user:hunter2@example.com/' }] }]
  };
  const { run, store } = await setup({
    dashboards: [
      { url_path: 'energy-overview', title: 'Energy', mode: 'storage' },
      { url_path: 'alpha-yaml', title: 'Alpha', mode: 'yaml' },
      { url_path: 'empty-board', title: 'Empty', mode: 'storage' },
      { url_path: 'string-board', title: 'Raw', mode: 'storage' }
    ],
    bodies: new Map<string, unknown>([
      ['energy-overview', secretBody],
      ['alpha-yaml', { title: 'Alpha', views: [] }],
      ['string-board', 'title: raw string body\npassword: supersecret']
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
    hash: dashboardHash(store.dashboards[0]!, secretBody),
    config: {
      title: 'Energy',
      views: [{ cards: [{ type: 'markdown', content: 'https://REDACTED@example.com/' }] }]
    }
  });
  assert.ok(!storage.stdout.includes('hunter2'));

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
    hash: dashboardHash(store.dashboards[2]!, null),
    bodyAbsent: true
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
    config: 'title: raw string body\npassword: REDACTED'
  });
  assert.ok(!rawString.stdout.includes('supersecret'));

  // Diffing two string bodies that differ only in credentials still reports a redacted change
  const secretDiff = configDiff(
    'title: Raw\npassword: oldsecret',
    'title: Raw\npassword: newsecret',
    new Secret('tok')
  );
  assert.deepEqual(secretDiff, [
    {
      path: '',
      before: 'title: Raw\npassword: REDACTED',
      after: 'title: Raw\npassword: REDACTED'
    }
  ]);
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

  // YAML-mode config_not_found is also an error, never bodyAbsent
  store.readError = { code: 'config_not_found', message: 'No config found.' };
  const yamlMissing = await run(['get', 'dashboards', 'alpha-yaml']);
  assert.equal(yamlMissing.exitCode, 1);
  assert.match(yamlMissing.stderr, /^ha_error:/);
});

test('parseDashboardYaml rejects duplicate keys, custom tags, alias bombs, non-JSON values, depth and size', () => {
  assert.throws(() => parseDashboardYaml('a: 1\na: 2\n', 'test'), /valid YAML|unique/);
  assert.throws(
    () => parseDashboardYaml('views: !include views.yaml\n', 'test'),
    /unsupported|tag/
  );
  assert.throws(() => parseDashboardYaml('token: !secret api_key\n', 'test'), /unsupported|tag/);
  assert.throws(
    () => parseDashboardYaml('bin: !!binary R0lGODlh\n', 'test'),
    /disallowed YAML tag/
  );
  assert.throws(
    () => parseDashboardYaml('when: !!timestamp 2026-01-01\n', 'test'),
    /disallowed YAML tag/
  );
  assert.throws(() => parseDashboardYaml('x: .inf\n', 'test'), /non-JSON number/);
  assert.throws(() => parseDashboardYaml('x: .nan\n', 'test'), /non-JSON number/);
  assert.throws(() => parseDashboardYaml('1: value\n', 'test'), /non-string YAML mapping key/);
  assert.throws(() => parseDashboardYaml('a: 1\n---\nb: 2\n', 'test'), /exactly one YAML document/);
  assert.throws(() => parseDashboardYaml('- a\n- b\n', 'test'), /YAML mapping/);
  assert.throws(() => parseDashboardYaml('title: REDACTED\n', 'test'), /REDACTED/);

  const bomb = [
    'a: &a [1, 2, 3, 4]',
    'b: &b [*a, *a, *a, *a]',
    'c: &c [*b, *b, *b, *b]',
    'd: &d [*c, *c, *c, *c]',
    'e: &e [*d, *d, *d, *d]',
    'f: [*e, *e, *e, *e]'
  ].join('\n');
  assert.throws(() => parseDashboardYaml(bomb, 'test'), /expand|limit/);

  let deep = 'leaf';
  for (let i = 0; i <= MAX_DASHBOARD_DEPTH + 1; i++) {
    deep = `a:\n${deep
      .split('\n')
      .map((l) => `  ${l}`)
      .join('\n')}`;
  }
  assert.throws(() => parseDashboardYaml(deep, 'test'), /nesting depth/);

  const huge = `title: "${'x'.repeat(MAX_DASHBOARD_INPUT_BYTES + 10)}"\n`;
  assert.throws(() => parseDashboardYaml(huge, 'test'), /byte dashboard input limit/);
});

test('comment-only YAML changes produce identical canonical hash and empty semantic diff', () => {
  const a = parseDashboardYaml('views:\n  - title: Main\ntitle: Home\n', 'a');
  const b = parseDashboardYaml(
    '# Header comment\ntitle: Home # inline\nviews:\n  - title: Main\n',
    'b'
  );
  assert.equal(configHash(a), configHash(b));
  assert.deepEqual(configDiff(a, b), []);
});

test('parseDashboardPatch and applyDashboardPatch validate paths, ops, moves and non-mapping results', () => {
  assert.throws(
    () => parseDashboardPatch(JSON.stringify([{ op: 'add', path: 'no-slash', value: 1 }]), 'p'),
    /start with "\/"/
  );
  assert.throws(
    () => parseDashboardPatch(JSON.stringify([{ op: 'add', path: '/a~2b', value: 1 }]), 'p'),
    /invalid "~" escape/
  );
  assert.throws(
    () =>
      parseDashboardPatch(
        JSON.stringify([{ op: 'move', from: '/views/0', path: '/views/0/cards/0' }]),
        'p'
      ),
    /own child/
  );
  assert.throws(
    () =>
      parseDashboardPatch(
        JSON.stringify([{ op: 'replace', path: '/title', value: 'REDACTED' }]),
        'p'
      ),
    /REDACTED/
  );
  assert.throws(
    () =>
      parseDashboardPatch(
        JSON.stringify(
          Array.from({ length: MAX_DASHBOARD_PATCH_OPS + 1 }, () => ({
            op: 'replace',
            path: '/title',
            value: 'x'
          }))
        ),
        'p'
      ),
    /exceeding the limit/
  );

  assert.throws(
    () => applyDashboardPatch(sampleDashboard, [{ op: 'remove', path: '/nonexistent' }]),
    /does not exist/
  );
  assert.throws(
    () =>
      applyDashboardPatch(sampleDashboard, [
        { op: 'replace', path: '/views/0/cards/9', value: {} }
      ]),
    /out of bounds/
  );
  assert.throws(
    () => applyDashboardPatch(sampleDashboard, [{ op: 'test', path: '/title', value: 'Wrong' }]),
    /test value did not match/
  );
  assert.throws(
    () => applyDashboardPatch(sampleDashboard, [{ op: 'replace', path: '', value: ['not-a-map'] }]),
    /mapping/
  );

  assert.throws(
    () =>
      parseDashboardPatch(
        '[{"op":"replace","path":"/title","path":"/views","value":"x"}]',
        'patch'
      ),
    /unique/i
  );

  const moved = applyDashboardPatch(sampleDashboard, [
    { op: 'move', from: '/views/0/cards/1', path: '/views/0/cards/0' }
  ]);
  assert.notEqual(configHash(moved), configHash(sampleDashboard));
  const diff = configDiff(sampleDashboard, moved);
  assert.ok(diff.length > 0);
  const cards = (moved['views'] as { cards: { type: string; unknown_option?: number }[] }[])[0]!
    .cards;
  assert.equal(cards[0]!.type, 'custom:my-card');
  assert.equal(cards[0]!.unknown_option, 42);
  assert.equal(cards[1]!.type, 'entities');
});

test('apply dashboard --dry-run previews diff, hashes and issues without writing or backing up', async () => {
  const { run, ha, stateDir, store } = await setup();
  const yamlInput = [
    'title: Updated Energy',
    'views:',
    '  - title: Overview',
    '    cards:',
    '      - type: entities',
    '        entity_id: light.missing_lamp',
    '      - type: custom:my-card',
    '        unknown_option: 42',
    '        tap_action:',
    '          action: toggle',
    '        hold_action:',
    '          action: more-info'
  ].join('\n');

  const res = await run(
    ['apply', 'dashboard', 'energy-overview', '--file', '-', '--dry-run'],
    yamlInput
  );
  assert.equal(res.exitCode, 0, res.stderr);
  const out = res.json() as Record<string, unknown>;
  assert.equal(out['operation'], 'update');
  assert.equal(out['kind'], 'dashboard');
  assert.equal(out['id'], 'energy-overview');
  assert.equal(out['currentHash'], dashboardHash(store.dashboards[0]!, sampleDashboard));
  assert.ok(typeof out['nextHash'] === 'string');
  assert.ok(Array.isArray(out['diff']) && (out['diff'] as unknown[]).length > 0);
  assert.deepEqual(out['issues'], [
    { path: 'views[0].cards[0].entity_id', kind: 'entity', reference: 'light.missing_lamp' }
  ]);
  assert.equal(
    ha.sent.some((m) => m['type'] === 'lovelace/config/save'),
    false
  );
  await assert.rejects(() => readdir(join(stateDir, 'hactl', 'backups')));
});

test('apply dashboard checks card entity and entities references', async () => {
  const { run, store } = await setup();
  const yamlInput = [
    'title: Updated Energy',
    'views:',
    '  - title: Overview',
    '    cards:',
    '      - type: entities',
    '        entity: sensor.missing_one',
    '      - type: entities',
    '        entities:',
    '          - sensor.missing_two',
    '          - entity: sensor.missing_three',
    '      - type: markdown',
    '        entity: "{{ now() }}"',
    '        entities: [all]',
    '      - type: entities',
    '        entity: light.kitchen'
  ].join('\n');

  const res = await run(
    ['apply', 'dashboard', 'energy-overview', '--file', '-', '--dry-run'],
    yamlInput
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
    yamlInput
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
    yamlInput
  );
  assert.equal(allowed.exitCode, 0, allowed.stderr);
});

test('apply dashboard patches a card move with --if-hash, writes 0600 backup and verifies read-back', async () => {
  const { run, stateDir, store } = await setup();
  const patch = JSON.stringify([
    { op: 'move', from: '/views/0/cards/1', path: '/views/0/cards/0' }
  ]);
  const res = await run(
    [
      'apply',
      'dashboard',
      'energy-overview',
      '--patch',
      '-',
      '--if-hash',
      dashboardHash(store.dashboards[0]!, sampleDashboard)
    ],
    patch
  );
  assert.equal(res.exitCode, 0, res.stderr);
  const out = res.json() as Record<string, unknown>;
  assert.equal(out['operation'], 'update');
  assert.equal(out['kind'], 'dashboard');
  assert.equal(out['id'], 'energy-overview');
  assert.equal(out['verified'], true);
  assert.ok(typeof out['backupId'] === 'string');

  const backupsDir = join(stateDir, 'hactl', 'backups');
  assert.equal((await stat(backupsDir)).mode & 0o777, 0o700);
  const backupFile = join(backupsDir, `${out['backupId']}.json`);
  assert.equal((await stat(backupFile)).mode & 0o777, 0o600);
  const backup = JSON.parse(await readFile(backupFile, 'utf8')) as Record<string, unknown>;
  assert.equal(backup['kind'], 'dashboard');
  assert.equal(backup['version'], 2);
  assert.equal(backup['id'], 'energy-overview');
  assert.equal(backup['context'], 'home');
  assert.equal(backup['url'], 'https://ha.example');
  assert.deepEqual(backup['config'], dashboardData(store.dashboards[0]!, sampleDashboard));

  const saved = store.bodies.get('energy-overview') as { views: { cards: { type: string }[] }[] };
  assert.equal(saved.views[0]!.cards[0]!.type, 'custom:my-card');
});

test('apply dashboard enforces guards: stale hash, YAML-mode, recovery at dispatch, no-op, first save, placeholders and read-back mismatch', async () => {
  const { run, ha, store, stateDir } = await setup();
  const delRes = await run(['apply', 'dashboard', 'energy-overview', '--delete']);
  assert.equal(delRes.exitCode, -4);
  assert.match(delRes.stderr, /^usage_error:/);
  assert.equal(ha.sent.length, 0);

  const noGuard = await run(['apply', 'dashboard', 'energy-overview', '--file', '-'], 'title: A\n');
  assert.equal(noGuard.exitCode, -4);
  assert.match(noGuard.stderr, /^usage_error:/);
  assert.equal(ha.sent.length, 0);

  const redacted = await run(
    [
      'apply',
      'dashboard',
      'energy-overview',
      '--file',
      '-',
      '--if-hash',
      dashboardHash(store.dashboards[0]!, sampleDashboard)
    ],
    'title: REDACTED\n'
  );
  assert.equal(redacted.exitCode, -4);
  assert.match(redacted.stderr, /^usage_error:/);
  assert.equal(ha.sent.length, 0);

  const includeTag = await run(
    [
      'apply',
      'dashboard',
      'energy-overview',
      '--file',
      '-',
      '--if-hash',
      dashboardHash(store.dashboards[0]!, sampleDashboard)
    ],
    'views: !include views.yaml\n'
  );
  assert.equal(includeTag.exitCode, -4);
  assert.match(includeTag.stderr, /^usage_error:/);
  assert.equal(ha.sent.length, 0);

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
  const noopYaml = [
    '# comment only',
    'title: Energy',
    'views:',
    '  - title: Overview',
    '    cards:',
    '      - type: entities',
    '        entities: [light.kitchen]',
    '        entity_id: light.kitchen',
    '      - type: custom:my-card',
    '        unknown_option: 42'
  ].join('\n');
  const noop = await run(
    [
      'apply',
      'dashboard',
      'energy-overview',
      '--file',
      '-',
      '--if-hash',
      dashboardHash(store.dashboards[0]!, sampleDashboard)
    ],
    noopYaml
  );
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

  const listed = await run(
    ['apply', 'dashboard', 'empty-board', '--file', '-', '--if-absent', '--title', 'Empty'],
    'title: First\nviews: []\n'
  );
  assert.equal(listed.exitCode, 1);
  assert.match(listed.stderr, /^conflict:/);
  assert.match(listed.stderr, /--if-hash/);

  ha.sent.length = 0;
  const firstSave = await run(
    [
      'apply',
      'dashboard',
      'empty-board',
      '--file',
      '-',
      '--if-hash',
      dashboardHash(store.dashboards[2]!, null)
    ],
    'title: First\nviews: []\n'
  );
  assert.equal(firstSave.exitCode, 0, firstSave.stderr);
  const firstOut = firstSave.json() as Record<string, unknown>;
  assert.equal(firstOut['operation'], 'update');
  assert.equal(firstOut['verified'], true);
  assert.ok(typeof firstOut['backupId'] === 'string');
  const firstBackup = JSON.parse(
    await readFile(join(stateDir, 'hactl', 'backups', `${firstOut['backupId']}.json`), 'utf8')
  ) as Record<string, unknown>;
  assert.deepEqual(firstBackup['config'], dashboardData(store.dashboards[2]!, null));

  ha.sent.length = 0;
  store.onConfigRead = () => {
    store.recoveryMode = true;
  };
  const recDispatch = await run(
    [
      'apply',
      'dashboard',
      'energy-overview',
      '--file',
      '-',
      '--if-hash',
      dashboardHash(store.dashboards[0]!, sampleDashboard)
    ],
    'title: Changed\nviews: []\n'
  );
  assert.equal(recDispatch.exitCode, 1);
  assert.match(recDispatch.stderr, /^ha_error:.*recovery mode/);
  assert.equal(
    ha.sent.some((m) => m['type'] === 'lovelace/config/save'),
    false
  );
  store.recoveryMode = false;
  store.onConfigRead = undefined;

  store.onSave = () => {
    // Acknowledge save without updating stored body
  };
  const mismatch = await run(
    [
      'apply',
      'dashboard',
      'energy-overview',
      '--file',
      '-',
      '--if-hash',
      dashboardHash(store.dashboards[0]!, sampleDashboard)
    ],
    'title: Divergent\nviews: []\n'
  );
  assert.equal(mismatch.exitCode, 1);
  assert.match(mismatch.stderr, /^ha_error:.*does not match/);
  assert.match(mismatch.stderr, /hactl rollback \S+ --dry-run/);
});

test('apply dashboard refuses to back up a body containing the active token, and refuses patching a string body', async () => {
  const { run, ha, store } = await setup({
    dashboards: [
      { url_path: 'token-board', title: 'Token', mode: 'storage' },
      { url_path: 'string-board', title: 'String', mode: 'storage' }
    ],
    bodies: new Map<string, unknown>([
      ['token-board', { title: 'Has abc.def.ghi inside', views: [] }],
      ['string-board', 'raw string body']
    ])
  });

  const tokenRes = await run(
    [
      'apply',
      'dashboard',
      'token-board',
      '--file',
      '-',
      '--if-hash',
      dashboardHash(store.dashboards[0]!, { title: 'Has abc.def.ghi inside', views: [] })
    ],
    'title: Clean\nviews: []\n'
  );
  assert.equal(tokenRes.exitCode, 1);
  assert.match(tokenRes.stderr, /^ha_error:.*active token/);
  assert.equal(
    ha.sent.some((m) => m['type'] === 'lovelace/config/save'),
    false
  );

  const patchString = await run(
    [
      'apply',
      'dashboard',
      'string-board',
      '--patch',
      '-',
      '--if-hash',
      dashboardHash(store.dashboards[1]!, 'raw string body')
    ],
    JSON.stringify([{ op: 'replace', path: '/title', value: 'New' }])
  );
  assert.equal(patchString.exitCode, 1);
  assert.match(patchString.stderr, /^conflict:.*string body/);
});

test('rollback previews and restores a dashboard backup, refusing cross-target and intervening edits', async () => {
  const { run, ha, stateDir, store } = await setup();
  const editedYaml = 'title: Edited Energy\nviews: []\n';
  const applied = await run(
    [
      'apply',
      'dashboard',
      'energy-overview',
      '--file',
      '-',
      '--if-hash',
      dashboardHash(store.dashboards[0]!, sampleDashboard)
    ],
    editedYaml
  );
  assert.equal(applied.exitCode, 0, applied.stderr);
  const { backupId, hash: editedHash } = applied.json() as { backupId: string; hash: string };

  const preview = await run(['rollback', backupId, '--dry-run']);
  assert.equal(preview.exitCode, 0, preview.stderr);
  const previewOut = preview.json() as Record<string, unknown>;
  assert.equal(previewOut['operation'], 'rollback');
  assert.equal(previewOut['kind'], 'dashboard');
  assert.equal(previewOut['id'], 'energy-overview');
  assert.equal(previewOut['currentHash'], editedHash);
  assert.equal(previewOut['nextHash'], dashboardHash(store.dashboards[0]!, sampleDashboard));
  assert.ok(Array.isArray(previewOut['diff']) && (previewOut['diff'] as unknown[]).length > 0);

  store.bodies.set('energy-overview', { title: 'Someone Else Edited', views: [] });
  const conflict = await run(['rollback', backupId, '--if-hash', editedHash]);
  assert.equal(conflict.exitCode, 1);
  assert.match(conflict.stderr, /^conflict:/);

  const currentHash = dashboardHash(store.dashboards[0]!, store.bodies.get('energy-overview'));
  const restored = await run(['rollback', backupId, '--if-hash', currentHash]);
  assert.equal(restored.exitCode, 0, restored.stderr);
  assert.deepEqual(restored.json(), {
    operation: 'rollback',
    kind: 'dashboard',
    id: 'energy-overview',
    hash: dashboardHash(store.dashboards[0]!, sampleDashboard),
    verified: true
  });
  assert.deepEqual(store.bodies.get('energy-overview'), sampleDashboard);

  const otherId = '20260101T090000Z-other1';
  await writeBackup(join(stateDir, 'hactl', 'backups'), {
    backupId: otherId,
    context: 'home',
    url: 'https://other-ha.example',
    kind: 'dashboard',
    version: 2,
    id: 'energy-overview',
    createdAt: now.toISOString(),
    config: dashboardData(store.dashboards[0]!, sampleDashboard)
  });
  ha.sent.length = 0;
  const crossTarget = await run(['rollback', otherId, '--dry-run']);
  assert.equal(crossTarget.exitCode, -4);
  assert.match(crossTarget.stderr, /^usage_error:/);
  assert.equal(ha.sent.length, 0);
});

test('apply dashboard --if-absent validates title, hyphen and flags before connecting', async () => {
  const { run, ha } = await setup();
  const noTitle = await run(['apply', 'dashboard', 'new-board', '--if-absent', '--file', '-'], 'x');
  assert.equal(noTitle.exitCode, -4);
  assert.match(noTitle.stderr, /^usage_error:.*--title/);

  const noHyphen = await run(
    ['apply', 'dashboard', 'newboard', '--if-absent', '--title', 'New'],
    undefined
  );
  assert.equal(noHyphen.exitCode, -4);
  assert.match(noHyphen.stderr, /^usage_error:.*hyphen/);

  const metaDelete = await run([
    'apply',
    'dashboard',
    'energy-overview',
    '--delete',
    '--title',
    'X'
  ]);
  assert.equal(metaDelete.exitCode, -4);
  assert.match(metaDelete.stderr, /^usage_error:.*--delete/);

  const iconClash = await run([
    'apply',
    'dashboard',
    'energy-overview',
    '--icon',
    'mdi:x',
    '--clear-icon',
    '--if-hash',
    '0'.repeat(64)
  ]);
  assert.equal(iconClash.exitCode, -4);
  assert.match(iconClash.stderr, /^usage_error:.*--icon/);

  const nothing = await run(['apply', 'dashboard', 'energy-overview', '--if-hash', '0'.repeat(64)]);
  assert.equal(nothing.exitCode, -4);
  assert.match(nothing.stderr, /^usage_error:.*nothing to change/);

  assert.equal(ha.sent.length, 0);
});

test('apply dashboard --if-absent creates the dashboard and saves its body', async () => {
  const { run, store } = await setup();
  const created = await run(
    [
      'apply',
      'dashboard',
      'wall-panel',
      '--if-absent',
      '--title',
      'Wall',
      '--icon',
      'mdi:tablet',
      '--file',
      '-'
    ],
    'views: []\n'
  );
  assert.equal(created.exitCode, 0, created.stderr);
  const out = created.json() as Record<string, unknown>;
  assert.equal(out['operation'], 'create');
  assert.equal(out['id'], 'wall-panel');
  assert.equal(out['verified'], true);
  assert.equal('backupId' in out, false);
  const entry = store.dashboards.find((d) => d.url_path === 'wall-panel');
  assert.ok(entry !== undefined);
  assert.equal(entry.mode, 'storage');
  assert.equal(entry.icon, 'mdi:tablet');
  assert.equal(entry.title, 'Wall');
  assert.equal(entry.show_in_sidebar, true);
  assert.equal(entry.require_admin, false);
  assert.deepEqual(store.bodies.get('wall-panel'), { views: [] });

  const clashed = await run(
    ['apply', 'dashboard', 'media-browser', '--if-absent', '--title', 'Clash'],
    undefined
  );
  assert.equal(clashed.exitCode, 1);
  assert.match(clashed.stderr, /^conflict:.*panel/);
});

test('apply dashboard metadata flags update the entry and leave the body untouched', async () => {
  const { run, store } = await setup();
  const res = await run([
    'apply',
    'dashboard',
    'energy-overview',
    '--no-sidebar',
    '--require-admin',
    '--clear-icon',
    '--title',
    'Energy 2',
    '--if-hash',
    dashboardHash(store.dashboards[0]!, sampleDashboard)
  ]);
  assert.equal(res.exitCode, 0, res.stderr);
  const entry = store.dashboards[0]!;
  assert.equal(entry.title, 'Energy 2');
  assert.equal(entry.icon, undefined);
  assert.equal(entry.show_in_sidebar, false);
  assert.equal(entry.require_admin, true);
  assert.deepEqual(store.bodies.get('energy-overview'), sampleDashboard);
  const out = res.json() as Record<string, unknown>;
  assert.equal(out['operation'], 'update');
  assert.equal(out['hash'], dashboardHash(entry, sampleDashboard));

  const noop = await run([
    'apply',
    'dashboard',
    'energy-overview',
    '--no-sidebar',
    '--require-admin',
    '--clear-icon',
    '--title',
    'Energy 2',
    '--if-hash',
    String(out['hash'])
  ]);
  assert.equal(noop.exitCode, 0, noop.stderr);
  assert.equal((noop.json() as Record<string, unknown>)['operation'], 'noop');
});

test('apply dashboard --delete backs up meta and body, removes the dashboard and verifies', async () => {
  const { run, stateDir, store } = await setup();
  const entry = store.dashboards[0]!;
  const res = await run([
    'apply',
    'dashboard',
    'energy-overview',
    '--delete',
    '--if-hash',
    dashboardHash(entry, sampleDashboard)
  ]);
  assert.equal(res.exitCode, 0, res.stderr);
  const out = res.json() as Record<string, unknown>;
  assert.deepEqual(out, {
    operation: 'delete',
    kind: 'dashboard',
    id: 'energy-overview',
    backupId: out['backupId'],
    verified: true
  });
  assert.ok(store.dashboards.every((d) => d.url_path !== 'energy-overview'));
  const backup = JSON.parse(
    await readFile(join(stateDir, 'hactl', 'backups', `${out['backupId']}.json`), 'utf8')
  ) as Record<string, unknown>;
  assert.equal(backup['kind'], 'dashboard');
  assert.equal(backup['version'], 2);
  assert.deepEqual(backup['config'], dashboardData(entry, sampleDashboard));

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

test('apply dashboard partial create reports the live hash and the finishing command', async () => {
  const { run, store } = await setup({ saveError: { code: 'x', message: 'save blew up' } });
  const res = await run(
    ['apply', 'dashboard', 'wall-panel', '--if-absent', '--title', 'Wall', '--file', '-'],
    'views: []\n'
  );
  assert.equal(res.exitCode, 1);
  const liveHash = dashboardHash(
    store.dashboards.find((d) => d.url_path === 'wall-panel')!,
    null
  );
  assert.match(res.stderr, new RegExp(`apply dashboard wall-panel --if-hash ${liveHash}`));
});

test('rollback --if-absent recreates a deleted dashboard with its recorded metadata and body', async () => {
  const { run, store } = await setup();
  const deleted = await run([
    'apply',
    'dashboard',
    'energy-overview',
    '--delete',
    '--if-hash',
    dashboardHash(store.dashboards[0]!, sampleDashboard)
  ]);
  const { backupId } = deleted.json() as { backupId: string };

  const recreated = await run(['rollback', backupId, '--if-absent']);
  assert.equal(recreated.exitCode, 0, recreated.stderr);
  const entry = store.dashboards.find((d) => d.url_path === 'energy-overview')!;
  assert.deepEqual(store.bodies.get('energy-overview'), sampleDashboard);
  assert.equal(entry.icon, 'mdi:lightning-bolt');
  assert.equal(entry.title, 'Energy');
  assert.equal((recreated.json() as Record<string, unknown>)['verified'], true);
});

test('rollback refuses an old body-only dashboard backup', async () => {
  const { run, stateDir, store } = await setup();
  await writeBackup(join(stateDir, 'hactl', 'backups'), {
    backupId: '20260101T090000Z-oldone',
    context: 'home',
    url: 'https://ha.example',
    kind: 'dashboard',
    id: 'energy-overview',
    createdAt: now.toISOString(),
    config: sampleDashboard
  });
  const res = await run(['rollback', '20260101T090000Z-oldone', '--if-hash', '0'.repeat(64)]);
  assert.equal(res.exitCode, -4);
  assert.match(res.stderr, /^usage_error:.*old/);
  assert.ok(store.bodies.has('energy-overview'));
});
