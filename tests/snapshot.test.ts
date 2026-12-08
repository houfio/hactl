import assert from 'node:assert/strict';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ContextDefinition } from '../src/contexts.ts';
import { diffSnapshots, targetFingerprint, type SnapshotFile } from '../src/snapshot.ts';
import { FakeHa, FakeKeychain, haFixtures, hactl, tempDir } from './helpers.ts';

const fixtures = await haFixtures();
const states = fixtures['get_states'] as {
  entity_id: string;
  state: string;
  attributes: unknown;
}[];

const homeContext: ContextDefinition = {
  name: 'home',
  url: 'https://ha.example',
  install: { type: 'haos' }
};
const homeFingerprint = targetFingerprint(homeContext);

const file = (part: Partial<SnapshotFile>): SnapshotFile => ({
  schemaVersion: 3,
  capturedAt: '2026-12-06T00:00:00.000Z',
  targetFingerprint: homeFingerprint,
  scope: {},
  entities: [],
  devices: [],
  areas: [],
  floors: [],
  labels: [],
  configEntries: [],
  ...part
});

async function setup() {
  const home = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'contexts.json'), JSON.stringify({ contexts: [homeContext] }));
  await writeFile(join(folder, 'config.json'), JSON.stringify({ context: 'home' }));
  const keychain = new FakeKeychain();
  const ha = new FakeHa();
  keychain.tokens.set('home', ha.token);
  ha.results = { ...fixtures };
  const now = new Date('2026-12-06T10:00:00.000Z');
  const run = (args: string[], stdin?: string) =>
    hactl(args, { home, keychain, ha, ...(stdin === undefined ? {} : { stdin }), now });
  return { home, folder, ha, keychain, run };
}

const setState = (ha: FakeHa, entityId: string, state: string, attributes?: unknown) => {
  ha.results['get_states'] = states.map((item) =>
    item.entity_id === entityId
      ? { ...item, state, attributes: attributes === undefined ? item.attributes : attributes }
      : item
  );
};

test('the diff engine reports added, removed and changed items', () => {
  const before = file({
    entities: [
      { id: 'a', state: 'on' },
      { id: 'b', state: 'off' },
      { id: 'c', state: 'on' }
    ]
  });
  const after = file({
    entities: [
      { id: 'a', state: 'on' },
      { id: 'c', state: 'off' },
      { id: 'd', state: 'on' }
    ]
  });
  assert.deepEqual(diffSnapshots(before, after), {
    changed: true,
    entities: {
      added: [{ id: 'd', state: 'on' }],
      removed: [{ id: 'b', state: 'off' }],
      changed: [{ id: 'c', changes: { state: { before: 'on', after: 'off' } } }]
    }
  });
});

test('the diff engine flattens attribute changes and omits absent sides', () => {
  const before = file({ entities: [{ id: 'a', state: 'on', attributes: { x: 1, y: null } }] });
  const after = file({
    entities: [{ id: 'a', state: 'on', attributes: { x: 2, z: [1, 2] } }]
  });
  assert.deepEqual(diffSnapshots(before, after), {
    changed: true,
    entities: {
      changed: [
        {
          id: 'a',
          changes: {
            'attributes.x': { before: 1, after: 2 },
            'attributes.y': { before: null },
            'attributes.z': { after: [1, 2] }
          }
        }
      ]
    }
  });
});

test('the diff engine reports identical snapshots as undefined', () => {
  const snap = file({
    entities: [{ id: 'a', state: 'on', attributes: { x: { deep: [1] } } }],
    areas: [{ id: 'hall', name: 'Hall' }]
  });
  assert.equal(diffSnapshots(snap, structuredClone(snap)), undefined);
});

test('snapshot prints sorted sections with scope and schemaVersion', async () => {
  const { run } = await setup();
  const result = await run(['snapshot']);
  assert.equal(result.exitCode, 0, result.stderr);
  const snap = result.json() as SnapshotFile;
  assert.equal(snap.schemaVersion, 3);
  assert.equal(snap.targetFingerprint, homeFingerprint);
  assert.match(snap.targetFingerprint, /^[0-9a-f]{64}$/);
  assert.equal(snap.capturedAt, '2026-12-06T10:00:00.000Z');
  assert.deepEqual(snap.scope, {});
  assert.deepEqual(
    snap.entities.map((item) => item.id),
    states.map((item) => item.entity_id).sort()
  );
  const kitchen = snap.entities.find((item) => item.id === 'light.kitchen')!;
  assert.deepEqual(kitchen, {
    id: 'light.kitchen',
    name: 'Ceiling',
    state: 'on',
    area: 'kitchen',
    areaFrom: 'device',
    device: 'dev-kitchen',
    integration: 'hue',
    labels: ['lights']
  });
  assert.equal(snap.devices.length, 2);
  assert.equal(snap.areas.length, 3);
  assert.equal(snap.floors.length, 2);
  assert.equal(snap.labels.length, 2);
  assert.deepEqual(
    snap.configEntries.map((item) => item.id),
    ['c1', 'c2', 'c3']
  );
  assert.deepEqual(
    snap.configEntries.map((item) => Object.keys(item).sort()),
    [
      ['domain', 'id', 'state', 'title'],
      ['domain', 'id', 'state', 'title'],
      ['domain', 'id', 'state', 'title']
    ]
  );
  assert.ok(snap.entities.every((item) => item['attributes'] === undefined));
});

test('snapshot --area records the scope and keeps transitively referenced records', async () => {
  const { run } = await setup();
  const result = await run(['snapshot', '--area', 'hall']);
  assert.equal(result.exitCode, 0, result.stderr);
  const snap = result.json() as SnapshotFile;
  assert.deepEqual(snap.scope, { area: 'hall' });
  assert.deepEqual(
    snap.entities.map((item) => item.id),
    ['sensor.hall_temp']
  );
  assert.deepEqual(
    snap.devices.map((item) => item.id),
    ['dev-kitchen']
  );
  assert.deepEqual(snap.areas.map((item) => item.id).sort(), ['hall', 'kitchen']);
  assert.deepEqual(
    snap.floors.map((item) => item.id),
    ['ground']
  );
  assert.deepEqual(snap.labels, []);
  // Only the entries of the scoped entities and their devices are captured.
  assert.deepEqual(
    snap.configEntries.map((item) => item.id),
    ['c1', 'c2']
  );
});

test('snapshot --attributes --out writes a redacted file and prints counts', async () => {
  const { home, ha, run } = await setup();
  ha.results['get_states'] = [
    ...states,
    {
      entity_id: 'camera.door',
      state: 'https://x/p?token=abc',
      attributes: { access_token: 'secret123', friendly_name: 'Door' },
      last_changed: 'x'
    }
  ];
  const path = join(home, 'snap.json');
  const result = await run(['snapshot', '--attributes', '--out', 'snap.json']);
  assert.equal(result.exitCode, 0, result.stderr);
  const counts = result.json() as { path: string; counts: Record<string, number> };
  assert.equal(counts.path, 'snap.json');
  assert.equal(counts.counts['entities'], states.length + 1);
  assert.equal(counts.counts['configEntries'], 3);
  const mode = (await stat(path)).mode & 0o777;
  assert.equal(mode, 0o600);
  const raw = await readFile(path, 'utf8');
  assert.ok(!raw.includes('ha.example'), 'raw snapshot leaks the context URL');
  assert.ok(!raw.includes(ha.token), 'raw snapshot leaks the token');
  const snap = JSON.parse(raw) as SnapshotFile;
  assert.equal(snap.schemaVersion, 3);
  assert.equal(snap.targetFingerprint, homeFingerprint);
  assert.deepEqual(snap.scope, { attributes: true });
  const door = snap.entities.find((item) => item.id === 'camera.door')!;
  assert.deepEqual(door['attributes'], { access_token: 'REDACTED', friendly_name: 'Door' });
  assert.equal(door['state'], 'https://x/p?token=REDACTED');
});

test('snapshot fails not_found on an unknown area', async () => {
  const { run } = await setup();
  const result = await run(['snapshot', '--area', 'nope']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /not_found.*area "nope"/);
});

test('snapshot --out to a directory, or under a file, fails usage_error', async () => {
  const { home, run } = await setup();
  await mkdir(join(home, 'adir'));
  const asDir = await run(['snapshot', '--out', 'adir']);
  assert.equal(asDir.exitCode, -4);
  assert.match(asDir.stderr, /usage_error: --out "adir" is a directory/);
  assert.doesNotMatch(asDir.stderr, /internal_error/);
  await writeFile(join(home, 'afile'), 'x');
  const underFile = await run(['snapshot', '--out', 'afile/snap.json']);
  assert.equal(underFile.exitCode, -4);
  assert.match(underFile.stderr, /usage_error: cannot write --out "afile\/snap\.json"/);
  assert.doesNotMatch(underFile.stderr, /internal_error/);
});

test('diff reports state and attribute changes against an --attributes snapshot', async () => {
  const { home, ha, run } = await setup();
  const path = join(home, 'before.json');
  await run(['snapshot', '--attributes', '--out', path]);
  setState(ha, 'light.kitchen', 'off', {
    brightness: 64,
    color_mode: 'brightness',
    friendly_name: 'Kitchen ceiling'
  });
  const result = await run(['diff', path]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    changed: true,
    entities: {
      changed: [
        {
          id: 'light.kitchen',
          changes: {
            state: { before: 'on', after: 'off' },
            'attributes.brightness': { before: 180, after: 64 }
          }
        }
      ]
    }
  });
});

test('diff applies the snapshot scope to the live read', async () => {
  const { home, ha, run } = await setup();
  const path = join(home, 'hall.json');
  await run(['snapshot', '--area', 'hall', '--out', path]);
  setState(ha, 'light.kitchen', 'off');
  const outside = await run(['diff', path]);
  assert.deepEqual(outside.json(), { changed: false });
  setState(ha, 'sensor.hall_temp', '20');
  const inside = await run(['diff', path]);
  assert.equal((inside.json() as { changed: boolean }).changed, true);
});

test('diff reports registry writes to aliases, icon, labels and hidden state', async () => {
  const { home, ha, run } = await setup();
  const path = join(home, 'before.json');
  await run(['snapshot', '--out', path]);
  // The registry reads after `hactl registry entity update`/`area update` writes.
  ha.results['config/entity_registry/get_entries'] = {
    'light.kitchen': { aliases: ['Worktop'] }
  };
  ha.results['config/entity_registry/list'] = (
    ha.results['config/entity_registry/list'] as { entity_id: string }[]
  ).map((entry) =>
    entry.entity_id === 'light.kitchen'
      ? Object.assign({}, entry, {
          icon: 'mdi:ceiling-light',
          hidden_by: 'user',
          labels: ['lights', 'night']
        })
      : entry
  );
  ha.results['config/area_registry/list'] = (
    ha.results['config/area_registry/list'] as { area_id: string }[]
  ).map((area) =>
    area.area_id === 'kitchen'
      ? Object.assign({}, area, { icon: 'mdi:silverware', aliases: ['cook'] })
      : area
  );
  const result = await run(['diff', path]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    changed: true,
    entities: {
      changed: [
        {
          id: 'light.kitchen',
          changes: {
            labels: { before: ['lights'], after: ['lights', 'night'] },
            aliases: { after: ['Worktop'] },
            icon: { after: 'mdi:ceiling-light' },
            hidden: { after: true }
          }
        }
      ]
    },
    areas: {
      changed: [
        {
          id: 'kitchen',
          changes: {
            aliases: { before: [], after: ['cook'] },
            icon: { after: 'mdi:silverware' }
          }
        }
      ]
    }
  });
});

test('diff reports a deleted integration under configEntries.removed', async () => {
  const { home, ha, run } = await setup();
  const path = join(home, 'before.json');
  await run(['snapshot', '--out', path]);
  // The read after `hactl integration delete c3`.
  ha.results['config_entries/get'] = (
    ha.results['config_entries/get'] as { entry_id: string }[]
  ).filter((entry) => entry.entry_id !== 'c3');
  const result = await run(['diff', path]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    changed: true,
    configEntries: {
      removed: [{ id: 'c3', domain: 'zha', title: 'Zigbee', state: 'loaded' }]
    }
  });
});

test('diff fails not_found when the snapshot scope area no longer exists', async () => {
  const { home, ha, run } = await setup();
  const path = join(home, 'hall.json');
  await run(['snapshot', '--area', 'hall', '--out', path]);
  ha.results['config/area_registry/list'] = (
    ha.results['config/area_registry/list'] as { area_id: string }[]
  ).filter((area) => area.area_id !== 'hall');
  const result = await run(['diff', path]);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /not_found.*area "hall"/);
});

test('diff reads - from standard input', async () => {
  const { run } = await setup();
  const snap = await run(['snapshot']);
  const result = await run(['diff', '-'], snap.stdout);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { changed: false });
});

test('diff fails usage_error on invalid files without connecting', async () => {
  const { home, ha, run } = await setup();
  const garbage = join(home, 'not-json.txt');
  await writeFile(garbage, 'not json');
  const bad = await run(['diff', garbage]);
  assert.equal(bad.exitCode, -4);
  assert.match(bad.stderr, /usage_error.*not valid JSON/);
  const stale2 = join(home, 'v2.json');
  await writeFile(
    stale2,
    JSON.stringify({ ...file({}), configEntries: undefined, schemaVersion: 2 })
  );
  const version2 = await run(['diff', stale2]);
  assert.equal(version2.exitCode, -4);
  assert.match(version2.stderr, /usage_error.*version-2 snapshot/);
  const version = join(home, 'v4.json');
  await writeFile(version, JSON.stringify({ ...file({}), schemaVersion: 4 }));
  const wrong = await run(['diff', version]);
  assert.equal(wrong.exitCode, -4);
  assert.match(wrong.stderr, /usage_error.*version-4 snapshot/);
  const legacy = join(home, 'v1.json');
  const { targetFingerprint: _fingerprint, ...v1shape } = file({});
  await writeFile(legacy, JSON.stringify({ ...v1shape, schemaVersion: 1 }));
  const stale = await run(['diff', legacy]);
  assert.equal(stale.exitCode, -4);
  assert.match(stale.stderr, /usage_error.*version-1 snapshot/);
  const missing = await run(['diff', join(home, 'absent.json')]);
  assert.equal(missing.exitCode, -4);
  assert.match(missing.stderr, /usage_error.*does not exist/);
  assert.equal(ha.urls.length, 0);
});

test('diff accepts a context URL that normalizes to the snapshot URL', async () => {
  const { home, folder, run } = await setup();
  const path = join(home, 'snap.json');
  await run(['snapshot', '--out', path]);
  await writeFile(
    join(folder, 'contexts.json'),
    JSON.stringify({ contexts: [{ ...homeContext, url: 'https://ha.example/' }] })
  );
  const result = await run(['diff', path]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { changed: false });
});

test('diff fails conflict before connecting when the context name or URL differs', async () => {
  const { home, folder, ha, keychain, run } = await setup();
  const path = join(home, 'snap.json');
  await writeFile(path, JSON.stringify(file({})));

  await writeFile(
    join(folder, 'contexts.json'),
    JSON.stringify({ contexts: [{ ...homeContext, name: 'alias' }] })
  );
  await writeFile(join(folder, 'config.json'), JSON.stringify({ context: 'alias' }));
  keychain.tokens.set('alias', ha.token);
  const renamed = await run(['diff', path]);
  assert.equal(renamed.exitCode, 1);
  assert.match(renamed.stderr, /conflict.*another context or URL/);

  await writeFile(
    join(folder, 'contexts.json'),
    JSON.stringify({ contexts: [{ ...homeContext, url: 'https://ha2.example' }] })
  );
  await writeFile(join(folder, 'config.json'), JSON.stringify({ context: 'home' }));
  const moved = await run(['diff', path]);
  assert.equal(moved.exitCode, 1);
  assert.match(moved.stderr, /conflict.*another context or URL/);
  assert.equal(ha.urls.length, 0);
});

test('diff --cross-instance reports resource changes only against another target', async () => {
  const { home, folder, ha, run } = await setup();
  const path = join(home, 'snap.json');
  await run(['snapshot', '--out', path]);
  setState(ha, 'switch.hidden_plug', 'on');
  await writeFile(
    join(folder, 'contexts.json'),
    JSON.stringify({ contexts: [{ ...homeContext, url: 'https://ha2.example' }] })
  );
  const result = await run(['diff', path, '--cross-instance']);
  assert.equal(result.exitCode, 0, result.stderr);
  const diff = result.json() as Record<string, unknown> & { changed: boolean };
  assert.equal(diff.changed, true);
  assert.ok(!('targetFingerprint' in diff));
  assert.equal(ha.urls.length, 2);
  const coded = await run(['diff', path, '--cross-instance', '--exit-code']);
  assert.equal(coded.exitCode, 2);
  assert.equal(coded.stderr, '');
});

test('diff reports no changes on identical snapshots and --exit-code exits 2 on drift', async () => {
  const { home, ha, run } = await setup();
  const path = join(home, 'before.json');
  await run(['snapshot', '--out', path]);
  setState(ha, 'switch.hidden_plug', 'on');
  const drift = await run(['diff', path, '--exit-code']);
  assert.equal(drift.exitCode, 2);
  assert.equal(drift.stderr, '');
  assert.equal((drift.json() as { changed: boolean }).changed, true);
  ha.results['get_states'] = states;
  const unchanged = [await run(['diff', path]), await run(['diff', path, '--exit-code'])];
  for (const same of unchanged) {
    assert.equal(same.exitCode, 0, same.stderr);
    assert.deepEqual(same.json(), { changed: false });
  }
});
