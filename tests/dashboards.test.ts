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

interface DashboardState {
  dashboards: { url_path: string; title: string; mode: 'storage' | 'yaml' }[];
  bodies: Map<string, unknown>;
  recoveryMode: boolean;
  readError?: { code: string; message: string } | undefined;
  saveError?: { code: string; message: string } | undefined;
  onSave?: ((urlPath: string, config: unknown) => void) | undefined;
  onConfigRead?: ((urlPath: string, count: number) => void) | undefined;
}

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
      { url_path: 'energy-overview', title: 'Energy', mode: 'storage' },
      { url_path: 'alpha-yaml', title: 'Alpha YAML', mode: 'yaml' },
      { url_path: 'empty-board', title: 'Empty', mode: 'storage' }
    ],
    bodies:
      initial?.bodies ??
      new Map<string, unknown>([
        ['energy-overview', structuredClone(sampleDashboard)],
        ['alpha-yaml', { title: 'Alpha', views: [] }]
      ]),
    recoveryMode: initial?.recoveryMode ?? false,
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
    } else if (command === 'lovelace/dashboards/list') {
      ha.results['lovelace/dashboards/list'] = store.dashboards;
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

// --- 1.1 Dashboard reads ---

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
    mode: 'storage',
    hash: configHash(secretBody),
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
    mode: 'yaml',
    hash: configHash({ title: 'Alpha', views: [] }),
    config: { title: 'Alpha', views: [] }
  });

  const absent = await run(['get', 'dashboards', 'empty-board']);
  assert.equal(absent.exitCode, 0, absent.stderr);
  assert.deepEqual(absent.json(), {
    id: 'empty-board',
    title: 'Empty',
    mode: 'storage',
    bodyAbsent: true
  });

  const rawString = await run(['get', 'dashboards', 'string-board']);
  assert.equal(rawString.exitCode, 0, rawString.stderr);
  assert.deepEqual(rawString.json(), {
    id: 'string-board',
    title: 'Raw',
    mode: 'storage',
    hash: configHash(store.bodies.get('string-board')),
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

// --- 1.2 Bounded YAML & Patch decoding, hashing & diff ---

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

  // Alias bomb (exponential expansion)
  const bomb = [
    'a: &a [1, 2, 3, 4]',
    'b: &b [*a, *a, *a, *a]',
    'c: &c [*b, *b, *b, *b]',
    'd: &d [*c, *c, *c, *c]',
    'e: &e [*d, *d, *d, *d]',
    'f: [*e, *e, *e, *e]'
  ].join('\n');
  assert.throws(() => parseDashboardYaml(bomb, 'test'), /expand|limit/);

  // Nesting depth bound
  let deep = 'leaf';
  for (let i = 0; i <= MAX_DASHBOARD_DEPTH + 1; i++) {
    deep = `a:\n${deep
      .split('\n')
      .map((l) => `  ${l}`)
      .join('\n')}`;
  }
  assert.throws(() => parseDashboardYaml(deep, 'test'), /nesting depth/);

  // Size bound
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

  // Invalid runtime patch paths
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

  // Duplicate keys in JSON Patch are rejected
  assert.throws(
    () =>
      parseDashboardPatch(
        '[{"op":"replace","path":"/title","path":"/views","value":"x"}]',
        'patch'
      ),
    /unique/i
  );

  // Card move within cards array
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

// --- 2.1 Guarded writes ---

test('apply dashboard --dry-run previews diff, hashes and issues without writing or backing up', async () => {
  const { run, ha, stateDir } = await setup();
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
  assert.equal(out['currentHash'], configHash(sampleDashboard));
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
      configHash(sampleDashboard)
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

  // Verify backup file permissions and contents
  const backupsDir = join(stateDir, 'hactl', 'backups');
  assert.equal((await stat(backupsDir)).mode & 0o777, 0o700);
  const backupFile = join(backupsDir, `${out['backupId']}.json`);
  assert.equal((await stat(backupFile)).mode & 0o777, 0o600);
  const backup = JSON.parse(await readFile(backupFile, 'utf8')) as Record<string, unknown>;
  assert.equal(backup['kind'], 'dashboard');
  assert.equal(backup['id'], 'energy-overview');
  assert.equal(backup['context'], 'home');
  assert.equal(backup['url'], 'https://ha.example');
  assert.deepEqual(backup['config'], sampleDashboard);

  // Verify saved dashboard has moved card
  const saved = store.bodies.get('energy-overview') as { views: { cards: { type: string }[] }[] };
  assert.equal(saved.views[0]!.cards[0]!.type, 'custom:my-card');
});

test('apply dashboard enforces guards: stale hash, YAML-mode, recovery at dispatch, no-op, first save, placeholders and read-back mismatch', async () => {
  // 1. Pre-connection refusals: --delete, missing guard, redaction placeholder, include tag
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
      configHash(sampleDashboard)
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
      configHash(sampleDashboard)
    ],
    'views: !include views.yaml\n'
  );
  assert.equal(includeTag.exitCode, -4);
  assert.match(includeTag.stderr, /^usage_error:/);
  assert.equal(ha.sent.length, 0);

  // 2. Stale --if-hash fails conflict
  const stale = await run(
    ['apply', 'dashboard', 'energy-overview', '--file', '-', '--if-hash', '0'.repeat(64)],
    'title: New\n'
  );
  assert.equal(stale.exitCode, 1);
  assert.match(stale.stderr, /^conflict:/);

  // 3. YAML-mode dashboard fails conflict
  const yamlRefuse = await run(
    [
      'apply',
      'dashboard',
      'alpha-yaml',
      '--file',
      '-',
      '--if-hash',
      configHash({ title: 'Alpha', views: [] })
    ],
    'title: New\n'
  );
  assert.equal(yamlRefuse.exitCode, 1);
  assert.match(yamlRefuse.stderr, /^conflict:.*YAML mode/);

  // 4. Comment-only no-op saves nothing and writes no backup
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
      configHash(sampleDashboard)
    ],
    noopYaml
  );
  assert.equal(noop.exitCode, 0, noop.stderr);
  assert.deepEqual(noop.json(), {
    operation: 'noop',
    kind: 'dashboard',
    id: 'energy-overview',
    hash: configHash(sampleDashboard),
    verified: true
  });
  assert.equal(
    ha.sent.some((m) => m['type'] === 'lovelace/config/save'),
    false
  );

  // 5. First save with --if-absent succeeds with NO backupId
  const firstSave = await run(
    ['apply', 'dashboard', 'empty-board', '--file', '-', '--if-absent'],
    'title: First\nviews: []\n'
  );
  assert.equal(firstSave.exitCode, 0, firstSave.stderr);
  const firstOut = firstSave.json() as Record<string, unknown>;
  assert.equal(firstOut['operation'], 'create');
  assert.equal(firstOut['verified'], true);
  assert.equal('backupId' in firstOut, false);
  await assert.rejects(() => readdir(join(stateDir, 'hactl', 'backups')));

  // 6. Recovery mode turning on at dispatch recheck fails ha_error and saves nothing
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
      configHash(sampleDashboard)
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

  // 7. Read-back mismatch fails ha_error naming the backup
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
      configHash(sampleDashboard)
    ],
    'title: Divergent\nviews: []\n'
  );
  assert.equal(mismatch.exitCode, 1);
  assert.match(mismatch.stderr, /^ha_error:.*does not match/);
  assert.match(mismatch.stderr, /hactl rollback \S+ --dry-run/);
});

test('apply dashboard refuses to back up a body containing the active token, and refuses patching a string body', async () => {
  const { run, ha } = await setup({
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
      configHash({ title: 'Has abc.def.ghi inside', views: [] })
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
      configHash('raw string body')
    ],
    JSON.stringify([{ op: 'replace', path: '/title', value: 'New' }])
  );
  assert.equal(patchString.exitCode, 1);
  assert.match(patchString.stderr, /^conflict:.*string body/);
});

// --- 2.2 Dashboard backups and rollback ---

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
      configHash(sampleDashboard)
    ],
    editedYaml
  );
  assert.equal(applied.exitCode, 0, applied.stderr);
  const { backupId, hash: editedHash } = applied.json() as { backupId: string; hash: string };

  // Dry-run preview
  const preview = await run(['rollback', backupId, '--dry-run']);
  assert.equal(preview.exitCode, 0, preview.stderr);
  const previewOut = preview.json() as Record<string, unknown>;
  assert.equal(previewOut['operation'], 'rollback');
  assert.equal(previewOut['kind'], 'dashboard');
  assert.equal(previewOut['id'], 'energy-overview');
  assert.equal(previewOut['currentHash'], editedHash);
  assert.equal(previewOut['nextHash'], configHash(sampleDashboard));
  assert.ok(Array.isArray(previewOut['diff']) && (previewOut['diff'] as unknown[]).length > 0);

  // --if-absent is refused for dashboards
  const ifAbsent = await run(['rollback', backupId, '--if-absent']);
  assert.equal(ifAbsent.exitCode, -4);
  assert.match(ifAbsent.stderr, /^usage_error:.*--if-absent is not supported/);

  // Intervening edit fails conflict
  store.bodies.set('energy-overview', { title: 'Someone Else Edited', views: [] });
  const conflict = await run(['rollback', backupId, '--if-hash', editedHash]);
  assert.equal(conflict.exitCode, 1);
  assert.match(conflict.stderr, /^conflict:/);

  // Restore against the new live hash succeeds and verifies read-back
  const currentHash = configHash(store.bodies.get('energy-overview'));
  const restored = await run(['rollback', backupId, '--if-hash', currentHash]);
  assert.equal(restored.exitCode, 0, restored.stderr);
  assert.deepEqual(restored.json(), {
    operation: 'rollback',
    kind: 'dashboard',
    id: 'energy-overview',
    hash: configHash(sampleDashboard),
    verified: true
  });
  assert.deepEqual(store.bodies.get('energy-overview'), sampleDashboard);

  // Cross-target backup (different URL or context) is refused before connecting
  const otherId = '20260101T090000Z-other1';
  await writeBackup(join(stateDir, 'hactl', 'backups'), {
    backupId: otherId,
    context: 'home',
    url: 'https://other-ha.example',
    kind: 'dashboard',
    id: 'energy-overview',
    createdAt: now.toISOString(),
    config: sampleDashboard
  });
  ha.sent.length = 0;
  const crossTarget = await run(['rollback', otherId, '--dry-run']);
  assert.equal(crossTarget.exitCode, -4);
  assert.match(crossTarget.stderr, /^usage_error:/);
  assert.equal(ha.sent.length, 0);
});
