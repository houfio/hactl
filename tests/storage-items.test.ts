import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { configHash } from '../src/config-store.ts';
import { normalizeHelper, type HelperDomain } from '../src/helpers.ts';
import { FakeHa, FakeKeychain, haFixtures, hactl, tempDir } from './helpers.ts';

const fixtures = await haFixtures();
const now = new Date('2026-01-01T09:00:00.000Z');

const slug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9_]/g, '_');

interface HelperStore {
  items: Map<string, Record<string, unknown>>;
  registry: Record<string, unknown>[];
  states?: Record<string, unknown>[] | undefined;
  failUpdate?: string | undefined;
  /** Makes create assign `<id>_2`, like a colliding entry in HA's id manager. */
  forceRename?: boolean | undefined;
}

async function setup(store?: Partial<HelperStore>) {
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
  keychain.tokens.set('home', ha.token);
  ha.results = { ...fixtures };

  const items =
    store?.items ??
    new Map<string, Record<string, unknown>>([
      [
        'input_number.target_temp',
        { id: 'target_temp', name: 'Target temp', min: 5, max: 30, step: 0.5, mode: 'slider' }
      ]
    ]);
  ha.results['get_states'] = store?.states ?? [
    {
      entity_id: 'input_number.target_temp',
      state: '21',
      attributes: {},
      last_changed: '2026-01-01T00:00:00Z'
    },
    {
      entity_id: 'input_boolean.guest_mode',
      state: 'off',
      attributes: {},
      last_changed: '2026-01-01T00:00:00Z'
    }
  ];
  const registry = store?.registry ?? [
    {
      entity_id: 'input_number.target_temp',
      unique_id: 'target_temp',
      platform: 'input_number',
      name: null,
      original_name: 'Target temp'
    },
    {
      entity_id: 'input_boolean.guest_mode',
      unique_id: 'guest_mode',
      platform: 'input_boolean',
      name: null,
      original_name: 'Guest mode'
    }
  ];
  const failUpdate = () => store?.failUpdate;

  ha.onCommand = (command, message) => {
    delete ha.failures[command];
    if (command === 'config/entity_registry/list') {
      ha.results[command] = registry;
      return;
    }
    const match = /^([a-z_]+)\/(list|create|update|delete)$/.exec(command);
    if (match === null) return;
    const [, domain = '', op = ''] = match;
    const keyFor = (itemId: string) => `${domain}.${itemId}`;
    if (op === 'list') {
      ha.results[command] = [...items.entries()]
        .filter(([key]) => key.startsWith(`${domain}.`))
        .map(([, item]) => item);
      return;
    }
    if (op === 'create') {
      const fields = { ...(message as Record<string, unknown>) };
      delete fields['id'];
      delete fields['type'];
      let itemId = slug(String(fields['name']));
      if (store?.forceRename === true) itemId = `${itemId}_2`;
      while (items.has(keyFor(itemId))) itemId = `${itemId}_2`;
      const stored = normalizeHelper(domain as HelperDomain, itemId, fields);
      const item = { id: itemId, ...stored };
      items.set(keyFor(itemId), item);
      registry.push({
        entity_id: `${domain}.${itemId}`,
        unique_id: itemId,
        platform: domain,
        name: null,
        original_name: fields['name']
      });
      ha.results[command] = item;
      return;
    }
    const itemId = String(message?.[`${domain}_id`] ?? '');
    if (op === 'update') {
      if (failUpdate() !== undefined) {
        ha.failures[command] = { code: 'x', message: failUpdate()! };
        return;
      }
      const fields = { ...(message as Record<string, unknown>) };
      delete fields['id'];
      delete fields['type'];
      delete fields[`${domain}_id`];
      const stored = normalizeHelper(domain as HelperDomain, itemId, fields);
      items.set(keyFor(itemId), { id: itemId, ...stored });
      ha.results[command] = null;
      return;
    }
    items.delete(keyFor(itemId));
    const index = registry.findIndex(
      (entry) => entry['platform'] === domain && entry['unique_id'] === itemId
    );
    if (index >= 0) registry.splice(index, 1);
    ha.results[command] = null;
  };

  const run = (args: readonly string[], stdin?: string) =>
    hactl(args, {
      home,
      keychain,
      ha,
      env: { XDG_STATE_HOME: stateDir },
      now,
      ...(stdin === undefined ? {} : { stdin })
    });
  return { run, ha, items, registry, stateDir };
}

const settingsOf = (item: Record<string, unknown>): Record<string, unknown> => {
  const { id: _id, ...settings } = item;
  return settings;
};

const existing = settingsOf({
  id: 'target_temp',
  name: 'Target temp',
  min: 5,
  max: 30,
  step: 0.5,
  mode: 'slider'
});

test('get helpers lists storage helpers and YAML-defined helpers without hash', async () => {
  const { run } = await setup();
  const list = await run(['get', 'helpers']);
  assert.equal(list.exitCode, 0, list.stderr);
  assert.deepEqual(list.json(), [
    {
      id: 'input_boolean.guest_mode',
      entity: 'input_boolean.guest_mode',
      name: 'Guest mode'
    },
    {
      id: 'input_number.target_temp',
      entity: 'input_number.target_temp',
      name: 'Target temp',
      hash: configHash(existing)
    }
  ]);

  const single = await run(['get', 'helpers', 'input_number.target_temp']);
  assert.equal(single.exitCode, 0, single.stderr);
  assert.deepEqual(single.json(), {
    id: 'input_number.target_temp',
    entity: 'input_number.target_temp',
    hash: configHash(existing),
    config: existing
  });

  const yaml = await run(['get', 'helpers', 'input_boolean.guest_mode']);
  assert.equal(yaml.exitCode, 1);
  assert.match(yaml.stderr, /^not_found:/);
});

test('apply helper validates domain, id, file and guards before connecting', async () => {
  const { run, ha } = await setup();
  const badDomain = await run(
    ['apply', 'helper', 'template.outside', '--file', '-', '--if-absent'],
    '{}'
  );
  assert.equal(badDomain.exitCode, -4);
  assert.match(badDomain.stderr, /^usage_error:/);

  const badId = await run(
    ['apply', 'helper', 'input_number.Bad Id', '--file', '-', '--if-absent'],
    '{}'
  );
  assert.equal(badId.exitCode, -4);
  assert.match(badId.stderr, /^usage_error:/);

  const noGuard = await run(['apply', 'helper', 'input_number.target_temp', '--file', '-'], '{}');
  assert.equal(noGuard.exitCode, -4);
  const both = await run(
    [
      'apply',
      'helper',
      'input_number.x',
      '--file',
      '-',
      '--if-hash',
      'a'.repeat(64),
      '--if-absent'
    ],
    '{}'
  );
  assert.equal(both.exitCode, -4);
  assert.match(both.stderr, /cannot be combined/);

  const dashFlag = await run(
    ['apply', 'helper', 'input_number.x', '--file', '-', '--if-absent', '--title', 'X'],
    '{}'
  );
  assert.equal(dashFlag.exitCode, -4);
  assert.match(dashFlag.stderr, /only apply to dashboard/);

  const nonObject = await run(
    ['apply', 'helper', 'input_number.x', '--file', '-', '--if-absent'],
    '[1]'
  );
  assert.equal(nonObject.exitCode, -4);

  assert.equal(ha.sent.length, 0);
});

test('apply helper creates with the requested id, fixing the name in a second call', async () => {
  const { run, items, registry, ha } = await setup({ items: new Map(), registry: [] });
  const res = await run(
    ['apply', 'helper', 'input_select.scene_mode', '--file', '-', '--if-absent'],
    JSON.stringify({ name: 'Scene mode', options: ['a', 'b'] })
  );
  assert.equal(res.exitCode, 0, res.stderr);
  const out = res.json() as Record<string, unknown>;
  assert.equal(out['operation'], 'create');
  assert.equal(out['id'], 'input_select.scene_mode');
  assert.equal(out['verified'], true);
  const stored = items.get('input_select.scene_mode')!;
  assert.equal(stored['id'], 'scene_mode');
  assert.equal(stored['name'], 'Scene mode');
  assert.ok(
    registry.some(
      (entry) =>
        entry['entity_id'] === 'input_select.scene_mode' && entry['unique_id'] === 'scene_mode'
    )
  );
  const calls = ha.sent.map((m) => m['type']);
  assert.deepEqual(
    calls.filter((t) => t === 'input_select/create' || t === 'input_select/update'),
    ['input_select/create', 'input_select/update']
  );
  assert.equal(
    out['hash'],
    configHash(
      normalizeHelper('input_select', 'scene_mode', { name: 'Scene mode', options: ['a', 'b'] })
    )
  );
});

test('apply helper create without a name stores the id as name', async () => {
  const { run, items, ha } = await setup({ items: new Map(), registry: [] });
  const res = await run(
    ['apply', 'helper', 'input_button.doorbell', '--file', '-', '--if-absent'],
    JSON.stringify({ icon: 'mdi:bell' })
  );
  assert.equal(res.exitCode, 0, res.stderr);
  assert.equal(items.get('input_button.doorbell')!['name'], 'doorbell');
  assert.equal(
    ha.sent.some((m) => m['type'] === 'input_button/update'),
    false
  );
});

test('apply helper fails ha_error naming the assigned id when HA picks another', async () => {
  const { run } = await setup({
    items: new Map(),
    registry: [],
    forceRename: true
  });
  const res = await run(
    ['apply', 'helper', 'input_boolean.night_mode', '--file', '-', '--if-absent'],
    '{}'
  );
  assert.equal(res.exitCode, 1);
  assert.match(res.stderr, /ha_error:.*night_mode_2/);
  assert.match(res.stderr, /apply helper input_boolean\.night_mode_2 --delete --if-hash/);
});

test('apply helper partial create reports the live hash and finishing command', async () => {
  const { run, items } = await setup({
    items: new Map(),
    registry: [],
    failUpdate: 'update blew up'
  });
  const res = await run(
    ['apply', 'helper', 'input_select.scene_mode', '--file', '-', '--if-absent'],
    JSON.stringify({ name: 'Scene mode', options: ['a'] })
  );
  assert.equal(res.exitCode, 1);
  const liveHash = configHash(settingsOf(items.get('input_select.scene_mode')!));
  assert.match(res.stderr, /ha_error:.*update blew up/);
  assert.match(
    res.stderr,
    new RegExp(`apply helper input_select\\.scene_mode --if-hash ${liveHash}`)
  );
});

test('apply helper updates with a backup, and normalizes HA defaults into the hash', async () => {
  const { run, items, stateDir } = await setup();
  const res = await run(
    [
      'apply',
      'helper',
      'input_number.target_temp',
      '--file',
      '-',
      '--if-hash',
      configHash(existing)
    ],
    JSON.stringify({ name: 'Target temp', min: 10, max: 25 })
  );
  assert.equal(res.exitCode, 0, res.stderr);
  const out = res.json() as Record<string, unknown>;
  assert.equal(out['operation'], 'update');
  assert.equal(
    out['hash'],
    configHash({ name: 'Target temp', min: 10, max: 25, step: 1, mode: 'slider' })
  );
  const backup = JSON.parse(
    await readFile(join(stateDir, 'hactl', 'backups', `${out['backupId']}.json`), 'utf8')
  ) as Record<string, unknown>;
  assert.equal(backup['kind'], 'helper');
  assert.equal(backup['version'], 2);
  assert.deepEqual(backup['config'], existing);
  assert.deepEqual(items.get('input_number.target_temp'), {
    id: 'target_temp',
    name: 'Target temp',
    min: 10,
    max: 25,
    step: 1,
    mode: 'slider'
  });
});

test('apply helper normalization matches HA formats for timer, schedule and counter', async () => {
  const { run, items } = await setup({ items: new Map(), registry: [] });
  const timer = await run(
    ['apply', 'helper', 'timer.laundry', '--file', '-', '--if-absent'],
    JSON.stringify({ name: 'Laundry', duration: '01:02', restore: true })
  );
  assert.equal(timer.exitCode, 0, timer.stderr);
  assert.deepEqual(items.get('timer.laundry'), {
    id: 'laundry',
    name: 'Laundry',
    duration: '1:02:00',
    restore: true
  });

  const schedule = await run(
    ['apply', 'helper', 'schedule.heating', '--file', '-', '--if-absent'],
    JSON.stringify({
      name: 'Heating',
      wednesday: [
        { from: '18:30', to: '24:00' },
        { from: '08:00', to: '09:15' }
      ]
    })
  );
  assert.equal(schedule.exitCode, 0, schedule.stderr);
  assert.deepEqual(items.get('schedule.heating'), {
    id: 'heating',
    name: 'Heating',
    sunday: [],
    monday: [],
    tuesday: [],
    wednesday: [
      { from: '08:00:00', to: '09:15:00' },
      { from: '18:30:00', to: '24:00:00' }
    ],
    thursday: [],
    friday: [],
    saturday: []
  });

  const counter = await run(
    ['apply', 'helper', 'counter.visits', '--file', '-', '--if-absent'],
    JSON.stringify({ name: 'Visits' })
  );
  assert.equal(counter.exitCode, 0, counter.stderr);
  assert.deepEqual(items.get('counter.visits'), {
    id: 'visits',
    name: 'Visits',
    initial: 0,
    maximum: null,
    minimum: null,
    restore: true,
    step: 1
  });
});

test('apply helper is a noop on equal settings and refuses YAML-defined ids', async () => {
  const { run, ha } = await setup();
  const noop = await run(
    [
      'apply',
      'helper',
      'input_number.target_temp',
      '--file',
      '-',
      '--if-hash',
      configHash(existing)
    ],
    JSON.stringify({ name: 'Target temp', min: 5, max: 30, step: 0.5, mode: 'slider' })
  );
  assert.equal(noop.exitCode, 0, noop.stderr);
  assert.equal((noop.json() as Record<string, unknown>)['operation'], 'noop');
  assert.equal(
    ha.sent.some((m) => m['type'] === 'input_number/update'),
    false
  );

  const yaml = await run(
    ['apply', 'helper', 'input_boolean.guest_mode', '--file', '-', '--if-absent'],
    '{}'
  );
  assert.equal(yaml.exitCode, 1);
  assert.match(yaml.stderr, /^conflict:.*YAML/);

  const stale = await run(
    ['apply', 'helper', 'input_number.target_temp', '--file', '-', '--if-hash', '0'.repeat(64)],
    '{}'
  );
  assert.equal(stale.exitCode, 1);
  assert.match(stale.stderr, /^conflict:/);

  const listFailed = await run(
    ['apply', 'helper', 'input_number.target_temp', '--file', '-', '--if-absent'],
    '{}'
  );
  // --if-absent on an existing helper is a conflict, not a write.
  assert.equal(listFailed.exitCode, 1);
  assert.match(listFailed.stderr, /^conflict:.*exists/);
});

test('a restored registry orphan is not a helper: list omits it and --if-absent reuses it', async () => {
  const { run, items } = await setup({
    registry: [
      {
        entity_id: 'input_number.target_temp',
        unique_id: 'target_temp',
        platform: 'input_number',
        name: null,
        original_name: 'Target temp'
      },
      {
        entity_id: 'input_number.cycle_days',
        unique_id: 'cycle_days',
        platform: 'input_number',
        name: null,
        original_name: 'Cycle days',
        area_id: 'kitchen'
      }
    ],
    states: [
      {
        entity_id: 'input_number.target_temp',
        state: '21',
        attributes: {},
        last_changed: '2026-01-01T00:00:00Z'
      },
      {
        entity_id: 'input_number.cycle_days',
        state: 'unavailable',
        attributes: { restored: true },
        last_changed: '2026-01-01T00:00:00Z'
      }
    ]
  });

  const listed = (await run(['get', 'helpers'])).json() as Record<string, unknown>[];
  assert.equal(
    listed.some((helper) => helper['id'] === 'input_number.cycle_days'),
    false
  );
  const single = await run(['get', 'helpers', 'input_number.cycle_days']);
  assert.equal(single.exitCode, 1);
  assert.match(single.stderr, /^not_found:/);

  const res = await run(
    ['apply', 'helper', 'input_number.cycle_days', '--if-absent', '--file', '-'],
    JSON.stringify({ min: 0, max: 30, name: 'Cycle days' })
  );
  assert.equal(res.exitCode, 0, res.stderr);
  const out = res.json() as Record<string, unknown>;
  assert.equal(out['operation'], 'create');
  assert.equal(out['verified'], true);
  assert.ok(items.has('input_number.cycle_days'));
});

test('apply helper --delete previews the removed entity, backs up and verifies gone', async () => {
  const { run, items, registry, stateDir } = await setup();
  const preview = await run([
    'apply',
    'helper',
    'input_number.target_temp',
    '--delete',
    '--dry-run'
  ]);
  assert.equal(preview.exitCode, 0, preview.stderr);
  const previewOut = preview.json() as Record<string, unknown>;
  assert.equal(previewOut['operation'], 'delete');
  assert.equal(previewOut['removes'], 'input_number.target_temp');

  const res = await run([
    'apply',
    'helper',
    'input_number.target_temp',
    '--delete',
    '--if-hash',
    configHash(existing)
  ]);
  assert.equal(res.exitCode, 0, res.stderr);
  const out = res.json() as Record<string, unknown>;
  assert.deepEqual(out, {
    operation: 'delete',
    kind: 'helper',
    id: 'input_number.target_temp',
    backupId: out['backupId'],
    verified: true
  });
  assert.ok(!items.has('input_number.target_temp'));
  assert.ok(registry.every((entry) => entry['entity_id'] !== 'input_number.target_temp'));
  const backup = JSON.parse(
    await readFile(join(stateDir, 'hactl', 'backups', `${out['backupId']}.json`), 'utf8')
  ) as Record<string, unknown>;
  assert.equal(backup['kind'], 'helper');
  assert.deepEqual(backup['config'], existing);

  const missing = await run([
    'apply',
    'helper',
    'input_number.target_temp',
    '--delete',
    '--if-hash',
    '0'.repeat(64)
  ]);
  assert.equal(missing.exitCode, 1);
  assert.match(missing.stderr, /^not_found:/);
});

test('rollback restores a helper and --if-absent recreates a deleted one', async () => {
  const { run, items } = await setup();
  const changed = await run(
    [
      'apply',
      'helper',
      'input_number.target_temp',
      '--file',
      '-',
      '--if-hash',
      configHash(existing)
    ],
    JSON.stringify({ name: 'Target temp', min: 10, max: 25 })
  );
  const { backupId, hash: changedHash } = changed.json() as { backupId: string; hash: string };

  const restored = await run(['rollback', backupId, '--if-hash', changedHash]);
  assert.equal(restored.exitCode, 0, restored.stderr);
  assert.deepEqual(items.get('input_number.target_temp'), { id: 'target_temp', ...existing });

  const deleted = await run([
    'apply',
    'helper',
    'input_number.target_temp',
    '--delete',
    '--if-hash',
    configHash(existing)
  ]);
  const deletedId = (deleted.json() as Record<string, unknown>)['backupId'] as string;
  const recreated = await run(['rollback', deletedId, '--if-absent']);
  assert.equal(recreated.exitCode, 0, recreated.stderr);
  assert.deepEqual(items.get('input_number.target_temp'), { id: 'target_temp', ...existing });
});
