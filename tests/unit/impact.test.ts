import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { tempDir } from '../temp-dir.ts';
import { setup } from './helpers.ts';

const inspect = ['--dry-run', '--references'];
const energy = 'energy/get_prefs';

test('impact flags are preview only and validated offline', async () => {
  const { run, ha } = await setup();
  await Promise.all(
    [
      ['sync', 'push'],
      ['delete', 'helper', 'input_boolean.a'],
      ['apply', 'entity', 'light.kitchen', '--file', '-'],
      ['apply', 'area', 'kitchen', '--dry-run', '--file', '-']
    ].map(async (args) => {
      const result = await run([...args, '--references']);
      assert.equal(result.exitCode, 252, result.stderr);
      assert.match(result.stderr, /references/);
    })
  );
  assert.deepEqual(ha.urls, []);
});

test('rename and integration previews preserve the normal diff and inspect removed identities only', async () => {
  const { run, ha, store } = await setup();
  store.devices.push({ id: 'shared', config_entries: ['c1', 'c2'] });
  store.pushState('scene.runtime', 'off', { id: 'party' });
  store.configs.set('scene:party', { entities: { 'light.kitchen': { state: 'off' } } });
  const args = ['apply', 'entity', 'light.kitchen', '--file', '-'];
  const metadata = await run([...args, ...inspect], 'name: New');
  assert.ok(!('impact' in JSON.parse(metadata.stdout)));
  const input = 'entityId: light.new_id';
  const plain = await run([...args, '--dry-run'], input);
  assert.ok(!ha.sent.some((m) => m['type'] === energy));
  const { impact, ...rest } = JSON.parse((await run([...args, ...inspect], input)).stdout);
  assert.deepEqual(rest, plain.json());
  assert.deepEqual(impact.targets, [{ kind: 'entity', id: 'light.kitchen' }]);
  assert.partialDeepStrictEqual(impact.references, [
    { kind: 'scene', id: 'party', path: 'entities.light.kitchen', target: impact.targets[0] }
  ]);
  const deletion = JSON.parse((await run(['delete', 'integration', 'c1', ...inspect])).stdout);
  assert.deepEqual(deletion.diff.devices.unlinked, ['shared']);
  assert.deepEqual(deletion.impact.targets, [
    { kind: 'device', id: 'dev-kitchen' },
    ...impact.targets
  ]);
  assert.deepEqual(deletion.impact.references, impact.references);
});

test('editor removals resolve registry identities separately from script services', async () => {
  const { run, store } = await setup();
  store.pushState('script.caller', 'off');
  store.configs.set('script:caller', {
    sequence: [
      { action: 'script.notify' },
      { action: 'script.turn_on', target: { entity_id: 'script.renamed' } }
    ]
  });
  for (const kind of ['automation', 'scene', 'script']) {
    store.entities.push({ entity_id: `${kind}.renamed`, platform: kind, unique_id: 'notify' });
    store.configs.set(
      `${kind}:notify`,
      kind === 'scene'
        ? { entities: {} }
        : kind === 'automation'
          ? { triggers: [], actions: [] }
          : { sequence: [] }
    );
    // eslint-disable-next-line no-await-in-loop -- Each case extends the same registry.
    const { impact } = JSON.parse((await run(['delete', kind, 'notify', ...inspect])).stdout);
    const entity = { kind: 'entity', id: `${kind}.renamed` };
    const targets =
      kind === 'script' ? [entity, { kind: 'service', id: 'script.notify' }] : [entity];
    assert.deepEqual(impact.targets, targets);
    if (kind === 'script')
      assert.deepEqual(
        impact.references.map((r: { target: unknown }) => r.target),
        targets
      );
  }
  store.configs.set('scene:unmapped', { entities: {} });
  store.entities.push({ entity_id: 'script.duplicate', platform: 'script', unique_id: 'notify' });
  const ambiguous = JSON.parse(
    (await run(['delete', 'script', 'notify', ...inspect])).stdout
  ).impact;
  assert.deepEqual(ambiguous.targets, [{ kind: 'service', id: 'script.notify' }]);
  assert.equal(ambiguous.coverage.complete, false);
  assert.partialDeepStrictEqual((await run(['delete', 'scene', 'unmapped', ...inspect])).json(), {
    impact: {
      targets: [],
      coverage: { complete: false, skipped: [{ reason: 'unresolved_identity' }] }
    }
  });
});

test('storage settings stay readable without attributing an unknown or ambiguous entity', async () => {
  const { run, store } = await setup();
  const id = 'input_boolean.guest';
  store.helpers.set(id, {
    domain: 'input_boolean',
    id: 'guest',
    settings: { id: 'guest', name: 'Guest' }
  });
  const check = async () => {
    assert.partialDeepStrictEqual((await run(['get', 'helper', id])).json(), {
      entities: [],
      config: { name: 'Guest' }
    });
    assert.partialDeepStrictEqual((await run(['get', 'helper'])).json(), [{ id, entities: [] }]);
    const impact = JSON.parse((await run(['delete', 'helper', id, ...inspect])).stdout).impact;
    assert.deepEqual(impact.targets, []);
    assert.equal(impact.coverage.complete, false);
  };
  await check();
  for (const entity_id of [id, 'input_boolean.other'])
    store.entities.push({ entity_id, platform: 'input_boolean', unique_id: 'guest' });
  await check();
});

test('a conflicting deletion shows both live and newly selected consumers without scanning update-only plans', async () => {
  const { run, store, ha } = await setup();
  const cwd = await tempDir();
  const local = (...args: string[]) => run(args, undefined, { cwd });
  const areaRecord = { area_id: 'second', name: 'Second' };
  store.areas.push(areaRecord);
  await local('sync', 'pull', 'area', 'second');
  const area = join(cwd, 'areas/second.yaml');
  await writeFile(area, 'name: Different');
  const full = () => local('sync', 'push', ...inspect);
  const changed = await full();
  assert.partialDeepStrictEqual(changed.json(), [{ operation: 'update' }]);
  assert.ok(!ha.sent.some((m) => m['type'] === energy));
  await rename(area, join(cwd, 'removed'));
  await mkdir(join(cwd, 'scripts'));
  await writeFile(
    join(cwd, 'scripts/new.yaml'),
    'sequence: [{action: light.turn_on, target: {area_id: second}}]'
  );
  areaRecord.name = 'Remote edit';
  store.devices.push({ id: 'newdevice', area_id: 'second' });
  const result = await full();
  assert.partialDeepStrictEqual(result.json(), [
    { kind: 'script', operation: 'create' },
    {
      kind: 'area',
      operation: 'delete',
      conflict: true,
      impact: {
        references: [
          { kind: 'device', id: 'newdevice', path: 'area', target: { kind: 'area', id: 'second' } },
          { kind: 'script', file: 'scripts/new.yaml', path: 'sequence[0].target.area_id' }
        ]
      }
    }
  ]);
  const single = await local('sync', 'push', 'area', 'second', ...inspect);
  assert.deepEqual(
    JSON.parse(single.stdout)[0].impact.references.map((r: { kind: string }) => r.kind),
    ['device']
  );
});

test('targeted removal keeps live consumers while a full preview overlays selected files once', async () => {
  const { run, store, ha } = await setup();
  const cwd = await tempDir();
  const local = (...args: string[]) => run(args, undefined, { cwd });
  const helper = 'input_boolean.guest',
    entity = 'input_boolean.visitors';
  store.helpers.set(helper, {
    domain: 'input_boolean',
    id: 'guest',
    settings: { id: 'guest', name: 'Guest' }
  });
  store.entities.push({ platform: 'input_boolean', unique_id: 'guest', entity_id: entity });
  store.pushState('script.check', 'off');
  store.configs.set('script:check', {
    sequence: [
      { variables: { v: `{{ states('${entity}') }}` } },
      { action: 'input_boolean.turn_on', target: { entity_id: entity } }
    ]
  });
  for (const [kind, id] of [
    ['helper', helper],
    ['script', 'check']
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- Both pulls update the same lock.
    const pull = await local('sync', 'pull', kind, id);
    assert.equal(pull.exitCode, 0, pull.stderr);
  }
  const lock = join(cwd, 'hactl-lock.json'),
    before = await readFile(lock);
  const script = join(cwd, 'scripts/check.yaml');
  await rename(join(cwd, `helpers/${helper}.yaml`), join(cwd, 'removed'));
  await writeFile(script, 'sequence: []');
  const targeted = () => local('sync', 'push', 'helper', helper, ...inspect);
  const full = () => local('sync', 'push', ...inspect);
  const target = JSON.parse((await targeted()).stdout)[0];
  assert.deepEqual(target.issues, []);
  assert.partialDeepStrictEqual(target.impact, {
    targets: [{ kind: 'entity', id: entity }],
    references: [
      { id: 'check', evidence: 'template' },
      { id: 'check', evidence: 'literal' }
    ],
    coverage: { source: 'projected' }
  });
  assert.deepEqual(JSON.parse((await full()).stdout).at(-1).impact.references, []);
  await writeFile(script, 'bad: [');
  assert.deepEqual(JSON.parse((await targeted()).stdout)[0], target);
  await writeFile(script, `sequence: [{variables: {new: "{{ states('${entity}') }}"}}]`);
  // A matching storage key does not establish runtime ownership.
  const replacement = join(cwd, `helpers/${entity}.yaml`);
  await writeFile(replacement, 'name: Replacement');
  assert.partialDeepStrictEqual(JSON.parse((await full()).stdout).at(-1).impact.references, [
    { file: 'scripts/check.yaml', path: 'sequence[0].variables.new', evidence: 'template' }
  ]);
  await rename(replacement, join(cwd, 'replacement'));
  await rename(script, join(cwd, 'removed-script'));
  assert.deepEqual(JSON.parse((await targeted()).stdout)[0], target);
  ha.sent.length = 0;
  const both = JSON.parse((await full()).stdout);
  assert.equal(both.length, 2);
  for (const row of both) assert.deepEqual(row.impact.references, []);
  assert.equal(ha.sent.filter((m) => m['type'] === energy).length, 1);
  store.dashboards.set('meter-view', {
    itemId: 'main',
    url_path: 'meter-view',
    title: 'Meter',
    mode: 'storage',
    icon: null,
    require_admin: false,
    show_in_sidebar: true,
    body: { views: [{ cards: [{ type: 'statistic', entity }] }] }
  });
  const direct = JSON.parse((await run(['delete', 'helper', helper, ...inspect])).stdout).impact;
  const projected = JSON.parse((await full()).stdout).at(-1).impact;
  assert.deepEqual(projected.targets, [{ kind: 'entity', id: entity }]);
  assert.deepEqual(
    projected.references,
    direct.references.filter((r: { kind: string }) => r.kind === 'dashboard')
  );
  assert.equal(projected.references.length, 1);
  ha.failures[energy] = { code: 'unauthorized', message: 'denied' };
  const failed = await full();
  assert.equal(failed.stdout, '');
  assert.match(failed.stderr, /ha_error: .*admin token/);
  delete ha.failures[energy];
  ha.onCommand = (cmd) => {
    if (cmd === energy) writeFileSync(script, 'sequence: []');
  };
  const stale = await full();
  assert.equal(stale.stdout, '');
  assert.match(stale.stderr, /conflict: .*changed during sync/);
  assert.deepEqual(await readFile(lock), before);
  assert.ok(store.helpers.has(helper) && store.configs.has('script:check'));
});
