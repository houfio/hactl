import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { configHash } from '../../src/apply/store.ts';
import { saveAsHa } from './fake-ha.ts';
import { setup, readLock, writeLock, lockedIds, script, scriptRow } from './sync-helpers.ts';

test('problems of an unchanged file warn without blocking the rest of a push', async () => {
  const { run, cwd, store } = await setup(
    new Map([
      ['script:old', saveAsHa('script', 'old', { sequence: [{ action: 'script.missing' }] })]
    ])
  );
  assert.equal((await run(['sync', 'pull', 'script', 'old'])).exitCode, 0);
  store.configValidation['actions'] = {
    valid: false,
    error: 'no longer valid',
    errors: [{ message: 'no longer valid', path: [0] }]
  };
  await mkdir(join(cwd, 'areas'));
  await writeFile(join(cwd, 'areas/attic.yaml'), 'name: Attic');
  const warnings = [
    { path: 'sequence[0]', message: 'no longer valid' },
    { path: 'sequence[0].action', target: { kind: 'service', id: 'script.missing' } }
  ];
  const [, previewed] = (await run(['sync', 'push', '--dry-run'])).json() as object[];
  assert.partialDeepStrictEqual(previewed, { operation: 'noop', issues: [], warnings });
  assert.ok(!('errors' in previewed!));
  const pushed = await run(['sync', 'push']);
  assert.equal(pushed.exitCode, 0, pushed.stderr);
  assert.deepEqual(pushed.json(), [
    { kind: 'area', id: 'attic', operation: 'create', local: 'added' },
    { kind: 'script', id: 'old', operation: 'noop', warnings }
  ]);

  // Once the file itself is edited, the same problems count.
  store.configValidation = {};
  await writeFile(
    join(cwd, 'scripts/old.yaml'),
    'sequence: [{action: script.missing}]\nmode: queued'
  );
  assert.match((await run(['sync', 'push'])).stderr, /^not_found: .*script\.missing/);
});

test('an unchanged file is checked again after the push created what it was missing', async () => {
  const helper = 'input_boolean.guest';
  const sequence = [{ condition: 'state', entity_id: helper, state: 'on' }];
  const { run, cwd, store } = await setup(
    new Map([
      [
        'automation:old',
        saveAsHa('automation', 'old', { triggers: [], conditions: sequence, actions: [] })
      ]
    ])
  );
  assert.equal((await run(['sync', 'pull', 'automation', 'old'])).exitCode, 0);
  await mkdir(join(cwd, 'helpers'));
  await writeFile(join(cwd, `helpers/${helper}.yaml`), 'name: Guest');
  assert.partialDeepStrictEqual((await run(['sync', 'push', '--dry-run'])).json(), [
    { id: helper, operation: 'create' },
    { id: 'old', operation: 'noop', deferred: [{ target: { id: helper } }] }
  ]);
  assert.deepEqual((await run(['sync', 'push'])).json(), [
    { kind: 'helper', id: helper, operation: 'create', local: 'added' }
  ]);
  assert.ok(store.helpers.has(helper));
});

test('only providers selected for deployment satisfy new dependencies', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'helpers'));
  await mkdir(join(cwd, 'automations'));
  await writeFile(join(cwd, 'helpers/input_boolean.guest.yaml'), 'name: Guest');
  await writeFile(
    join(cwd, 'automations/guest.yaml'),
    'triggers: [{trigger: state, entity_id: input_boolean.guest}]\nactions: []'
  );
  const args = ['sync', 'push', 'automation', 'guest'];
  assert.partialDeepStrictEqual((await run([...args, '--dry-run'])).json(), [
    { issues: [{ path: 'triggers[0].entity_id', target: { id: 'input_boolean.guest' } }] }
  ]);
  assert.match((await run(args)).stderr, /^not_found:/);
  assert.equal(store.helpers.size, 0);
  assert.equal((await run(['sync', 'push', 'helper', 'input_boolean.guest'])).exitCode, 0);
  await rm(join(cwd, 'helpers/input_boolean.guest.yaml'));
  assert.equal((await run(args)).exitCode, 0);
  assert.equal(store.helpers.size, 1);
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
  await mkdir(join(cwd, 'helpers'));
  await writeFile(join(cwd, 'helpers/input_boolean.guest.yaml'), 'name: Guest');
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
  assert.equal(store.helpers.size, 0);
});

test('a failed registration read blocks the consumer even with the missing-reference override', async () => {
  const { run, cwd, ha, store } = await setup();
  await mkdir(join(cwd, 'helpers'));
  await mkdir(join(cwd, 'scripts'));
  await writeFile(join(cwd, 'helpers/input_boolean.guest.yaml'), 'name: Guest');
  await writeFile(
    join(cwd, 'scripts/caller.yaml'),
    'sequence: [{condition: state, entity_id: input_boolean.guest, state: "on"}]'
  );
  ha.onCommand = (cmd) => {
    if (cmd === 'get_states' && store.helpers.size) ha.failures[cmd] = 'denied';
  };
  const failed = await run(['sync', 'push', '--allow-unknown-refs']);
  assert.match(failed.stderr, /^ha_error: .*after 1 completed operation.*denied/);
  assert.equal(store.configs.has('script:caller'), false);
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
  assert.deepEqual(issues[0], {
    path: 'trigger[0].entity_id',
    target: { kind: 'entity', id: 'light.nonexistent' }
  });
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

test('an entity file may reference an area the same push creates', async () => {
  const { run, cwd, store } = await setup();
  await run(['sync', 'pull', 'entity', 'sensor.hall_temp']);
  await mkdir(join(cwd, 'areas'), { recursive: true });
  await writeFile(join(cwd, 'areas', 'office.yaml'), 'name: Office\n');
  await writeFile(
    join(cwd, 'entities', 'sensor.hall_temp.yaml'),
    'name: Hall temperature\narea: office\n'
  );
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  const writes = store.events.filter((event) =>
    /config\/(area|entity)_registry\/(create|update)/.test(event)
  );
  assert.deepEqual(writes, ['ws config/area_registry/create', 'ws config/entity_registry/update']);
  const entity = store.entities.find((e) => e['entity_id'] === 'sensor.hall_temp');
  assert.equal(entity?.['area_id'], 'office');
  assert.deepEqual(lockedIds(await readLock(cwd), 'area'), ['office']);
});

test('push fails when a file still references an area it deletes', async () => {
  const { run, cwd, store } = await setup();
  store.areas.push({ area_id: 'office', name: 'Office', aliases: [], labels: [], floor_id: null });
  store.entities.push({
    entity_id: 'light.desk',
    platform: 'hue',
    unique_id: 'desk-1',
    id: 'e9',
    area_id: 'office',
    labels: [],
    aliases: []
  });
  await mkdir(join(cwd, 'entities'), { recursive: true });
  await writeFile(join(cwd, 'entities', 'light.desk.yaml'), 'area: office\n');
  // A real lock entry for the area: pull it, then delete its file.
  await run(['sync', 'pull', 'area', 'office']);
  await rm(join(cwd, 'areas', 'office.yaml'));
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^not_found: area "office" referenced at area does not exist/);
  assert.equal(
    store.areas.some((a) => a['area_id'] === 'office'),
    true
  );
  assert.equal(
    store.events.filter((event) => /registry\/(delete|remove|update)/.test(event)).length,
    0
  );
});

test('new providers defer runtime references but the script service is known', async () => {
  const { run, cwd, store } = await setup();
  const helper = 'input_boolean.guest';
  const remind = 'script.remind';
  await mkdir(join(cwd, 'helpers'));
  await mkdir(join(cwd, 'scripts'));
  await writeFile(join(cwd, `helpers/${helper}.yaml`), 'name: Guest');
  await writeFile(join(cwd, 'scripts/remind.yaml'), 'sequence: []');
  await writeFile(
    join(cwd, 'scripts/caller.yaml'),
    `sequence: [{action: ${remind}}, {action: light.turn_on, target: {entity_id: [${helper}, ${remind}]}}]`
  );
  const check = ['check', '--workspace', '--references'];
  assert.partialDeepStrictEqual((await run(check)).json(), {
    valid: true,
    issues: [],
    deferred: [
      { reason: 'entity_registration', target: { id: helper } },
      { reason: 'entity_registration', target: { id: remind } }
    ]
  });
  const proposed = JSON.parse((await run(['sync', 'push', '--dry-run'])).stdout);
  assert.deepEqual(
    proposed.map((row: { id: string }) => row.id),
    [helper, 'remind', 'caller']
  );
  assert.deepEqual(
    proposed[2].deferred,
    [helper, remind].map((id, i) => ({
      path: `sequence[1].target.entity_id[${i}]`,
      target: { kind: 'entity', id },
      reason: 'entity_registration'
    }))
  );
  assert.deepEqual(proposed[2].issues, []);
  store.addHelper(helper, { name: 'Guest' });
  store.configs.set('script:remind', { sequence: [] });
  assert.partialDeepStrictEqual((await run(check)).json(), {
    valid: false,
    issues: [{ target: { id: helper } }, { target: { id: remind } }]
  });
  const preview = JSON.parse((await run(['sync', 'push', '--dry-run'])).stdout);
  assert.deepEqual(
    preview
      .find((row: { id: string }) => row.id === 'caller')
      .issues.map((issue: { target: { id: string } }) => issue.target.id),
    [helper, remind]
  );
});

test('a different runtime ID stops the consumer after checkpointing the helper', async () => {
  const { run, cwd, store, ha } = await setup();
  await mkdir(join(cwd, 'helpers'));
  await mkdir(join(cwd, 'scripts'));
  const id = 'input_boolean.guest';
  await writeFile(join(cwd, `helpers/${id}.yaml`), 'name: Guest');
  const file = join(cwd, 'scripts/caller.yaml');
  await writeFile(file, `sequence: [{condition: state, entity_id: ${id}, state: "on"}]`);
  const actual = 'input_boolean.visitors';
  ha.onCommand = () => {
    const entry = store.entities.find((row) => row['entity_id'] === id);
    if (entry) entry['entity_id'] = actual;
  };
  const result = await run(['sync', 'push', '--force']);
  assert.match(result.stderr, /^not_found: .*after 1 completed operation.*input_boolean\.guest/);
  assert.equal(store.configs.has('script:caller'), false);
  assert.deepEqual(lockedIds(await readLock(cwd), 'helper'), [id]);
  assert.deepEqual(lockedIds(await readLock(cwd), 'script'), []);
  await writeFile(file, `sequence: [{condition: state, entity_id: ${actual}, state: "on"}]`);
  assert.equal((await run(['sync', 'push'])).exitCode, 0);
});

test('a script can register a different entity before a same-kind consumer', async () => {
  const { run, cwd, store, ha } = await setup();
  await mkdir(join(cwd, 'scripts'));
  store.pushState('script.existing', 'off');
  await writeFile(
    join(cwd, 'scripts/remind.yaml'),
    'sequence: [{condition: state, entity_id: script.existing, state: "off"}]'
  );
  await writeFile(
    join(cwd, 'scripts/caller.yaml'),
    'sequence: [{action: script.remind}, {condition: state, entity_id: script.visitors, state: "off"}]'
  );
  assert.partialDeepStrictEqual((await run(['check', '--workspace', '--references'])).json(), {
    valid: true,
    issues: [],
    deferred: [{ id: 'caller', reason: 'entity_registration', target: { id: 'script.visitors' } }]
  });
  assert.partialDeepStrictEqual((await run(['sync', 'push', '--dry-run'])).json(), [
    { id: 'remind', issues: [] },
    { id: 'caller', issues: [], deferred: [{ reason: 'entity_registration' }] }
  ]);
  ha.onCommand = (cmd) => {
    if (cmd === 'get_states' && store.configs.has('script:remind'))
      store.pushState('script.visitors', 'off');
  };
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(store.configs.has('script:caller'));
});

test('unresolved script peers cannot justify each other by filename order', async () => {
  const { run, cwd } = await setup();
  await mkdir(join(cwd, 'scripts'));
  await Promise.all(
    ['first', 'second'].map((name, index) =>
      writeFile(
        join(cwd, `scripts/${name}.yaml`),
        `sequence: [{condition: state, entity_id: script.${index ? 'first' : 'second'}, state: "on"}]`
      )
    )
  );
  const result = JSON.parse((await run(['check', '--workspace', '--references'])).stdout);
  assert.deepEqual(result.deferred, []);
  assert.deepEqual(
    result.issues.map((row: { target: { id: string } }) => row.target.id),
    ['script.second', 'script.first']
  );
});

test('a renamed helper provides only its actual entity and loses it on removal', async () => {
  const { run, cwd, store } = await setup();
  const id = 'input_boolean.guest',
    runtime = 'input_boolean.visitors';
  store.addHelper(id, { name: 'Guest' });
  store.entities.push({
    entity_id: runtime,
    platform: 'input_boolean',
    unique_id: 'guest',
    id: 'e10',
    labels: [],
    aliases: []
  });
  assert.equal((await run(['sync', 'pull', 'helper', id])).exitCode, 0);
  await mkdir(join(cwd, 'scripts'));
  await writeFile(
    join(cwd, 'scripts/test.yaml'),
    `sequence: [{action: light.turn_on, target: {entity_id: [${id}, ${runtime}]}}]`
  );
  const check = async () =>
    JSON.parse((await run(['check', '--workspace', '--references'])).stdout).issues.map(
      (i: { target: { id: string } }) => i.target.id
    );
  assert.deepEqual(await check(), [id]);
  await rm(join(cwd, `helpers/${id}.yaml`));
  assert.deepEqual(await check(), [id, runtime]);
  await writeFile(join(cwd, 'helpers/input_boolean.replacement.yaml'), '[]');
  assert.partialDeepStrictEqual((await run(['check', '--workspace', '--references'])).json(), {
    issues: [{ code: 'config_error' }, { code: 'not_found', target: { id: runtime } }],
    deferred: [{ reason: 'invalid_provider', target: { id } }]
  });
  await writeFile(join(cwd, 'helpers/input_boolean.replacement.yaml'), 'name: Replacement');
  assert.deepEqual(await check(), [runtime]);
  assert.equal((await run(['sync', 'push'])).exitCode, 1);
  assert.ok(store.helpers.has(id));
  assert.equal(store.helpers.has('input_boolean.replacement'), false);
});

test('script services belong to the selected plan, not every script on disk', async () => {
  const { run, cwd } = await setup();
  await mkdir(join(cwd, 'scripts'));
  await mkdir(join(cwd, 'automations'));
  await writeFile(join(cwd, 'scripts/remind.yaml'), 'sequence: []');
  await writeFile(
    join(cwd, 'automations/go.yaml'),
    'triggers: []\nactions: [{action: script.remind}]'
  );
  assert.match(
    (await run(['sync', 'push', 'automation', 'go'])).stderr,
    /not_found: service "script.remind"/
  );
  const args = ['check', '--workspace', '--references'];
  assert.equal(JSON.parse((await run(args)).stdout).valid, true);
  await writeFile(join(cwd, 'scripts/remind.yaml'), 'alias: Invalid');
  assert.partialDeepStrictEqual((await run(args)).json(), {
    valid: false,
    deferred: [{ reason: 'invalid_provider', target: { kind: 'service', id: 'script.remind' } }]
  });
});

test('push fails when a file still references a helper it deletes', async () => {
  const form = saveAsHa('automation', 'guest', {
    alias: 'Guest',
    trigger: [{ platform: 'state', entity_id: 'input_boolean.guest_mode' }],
    action: []
  });
  const configs = new Map<string, unknown>([['automation:guest', form]]);
  const { run, cwd, store } = await setup(configs);
  store.addHelper('input_boolean.guest_mode', { name: 'Guest mode' });
  store.entities.push({
    entity_id: 'input_boolean.guest_mode',
    platform: 'input_boolean',
    unique_id: 'guest_mode',
    id: 'e8',
    labels: [],
    aliases: []
  });
  await mkdir(join(cwd, 'automations'), { recursive: true });
  await writeFile(
    join(cwd, 'automations', 'guest.yaml'),
    'alias: Guest\ntrigger:\n  - platform: state\n    entity_id: input_boolean.guest_mode\naction: []\n'
  );
  await writeLock(cwd, { automation: { guest: configHash(form) } });
  await run(['sync', 'pull', 'helper', 'input_boolean.guest_mode']);
  await rm(join(cwd, 'helpers', 'input_boolean.guest_mode.yaml'));
  assert.partialDeepStrictEqual((await run(['check', '--workspace', '--references'])).json(), {
    checked: 2,
    valid: false,
    issues: [{ file: 'automations/guest.yaml', target: { id: 'input_boolean.guest_mode' } }]
  });
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(
    result.stderr,
    /^not_found: entity "input_boolean\.guest_mode" referenced at trigger\[0\]\.entity_id/
  );
  assert.equal(store.helpers.has('input_boolean.guest_mode'), true);
  assert.equal(
    store.events.filter((event) => /\/(delete|remove|update|create)$/.test(event)).length,
    0
  );
});

test('push keeps what an item edited in HA still uses, but not its other missing references', async () => {
  const { run, cwd, store } = await setup();
  const helper = 'input_boolean.guest';
  store.addHelper(helper, { name: 'Guest' });
  store.pushState(helper, 'off');
  store.entities.push({
    entity_id: helper,
    id: 'e-guest',
    platform: 'input_boolean',
    unique_id: 'guest',
    labels: [],
    aliases: []
  });
  store.configs.set('script:user', script('user', 'Old'));
  await run(['sync', 'pull', 'helper', helper]);
  await run(['sync', 'pull', 'script', 'user']);
  const using = (...ids: string[]) =>
    saveAsHa('script', 'user', {
      alias: 'New',
      sequence: [{ action: 'light.turn_on', target: { entity_id: ids } }]
    });
  store.configs.set('script:user', using(helper, 'light.nonexistent'));
  await rm(join(cwd, `helpers/${helper}.yaml`));
  const preview = await run(['sync', 'push', '--dry-run']);
  assert.partialDeepStrictEqual(preview.json(), [
    scriptRow('user', {
      operation: 'skip',
      remote: 'modified',
      issues: [{ target: { kind: 'entity', id: helper } }]
    }),
    { id: helper, operation: 'delete' }
  ]);
  assert.match((await run(['sync', 'push'])).stderr, /^not_found: entity "input_boolean\.guest"/);
  assert.ok(store.helpers.has(helper));
  store.configs.set('script:user', using('light.nonexistent'));
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(!store.helpers.has(helper));
});

test('push creates a helper, then writes the entity file it registered', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'helpers'), { recursive: true });
  await writeFile(join(cwd, 'helpers', 'input_boolean.guest_mode.yaml'), 'name: Guest mode\n');
  await mkdir(join(cwd, 'entities'), { recursive: true });
  await writeFile(join(cwd, 'entities', 'input_boolean.guest_mode.yaml'), 'aliases:\n  - night\n');
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    { kind: 'helper', id: 'input_boolean.guest_mode', operation: 'create', local: 'added' },
    { kind: 'entity', id: 'input_boolean.guest_mode', operation: 'update', local: 'added' }
  ]);
  const entity = store.entities.find((e) => e['entity_id'] === 'input_boolean.guest_mode');
  assert.deepEqual(entity?.['aliases'], ['night']);
  const lock = await readLock(cwd);
  assert.equal(typeof lock['entity']?.['input_boolean.guest_mode']?.['id'], 'string');
});

test('push --dry-run marks a waiting entity file with pending: true', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'helpers'), { recursive: true });
  await writeFile(join(cwd, 'helpers', 'input_boolean.guest_mode.yaml'), 'name: Guest mode\n');
  await mkdir(join(cwd, 'entities'), { recursive: true });
  await writeFile(join(cwd, 'entities', 'input_boolean.guest_mode.yaml'), 'aliases:\n  - night\n');
  const result = await run(['sync', 'push', '--dry-run']);
  assert.equal(result.exitCode, 0, result.stderr);
  const preview = result.json() as Record<string, unknown>[];
  const entity = preview.find((entry) => entry['kind'] === 'entity');
  assert.equal(entity?.['operation'], 'update');
  assert.equal(entity?.['pending'], true);
  const helper = preview.find((entry) => entry['kind'] === 'helper');
  assert.equal(helper?.['operation'], 'create');
  assert.equal(store.helpers.size, 0);
  assert.equal(store.events.filter((event) => /\/(create|update)$/.test(event)).length, 0);
});

test('a pending entity that never appears fails after the creates it waited for', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'helpers'), { recursive: true });
  await writeFile(join(cwd, 'helpers', 'input_boolean.guest_mode.yaml'), 'name: Guest mode\n');
  await mkdir(join(cwd, 'entities'), { recursive: true });
  await writeFile(join(cwd, 'entities', 'input_boolean.guest.yaml'), 'aliases:\n  - night\n');
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(
    result.stderr,
    /not_found: sync push failed at entity "input_boolean\.guest" after 1 completed operation\(s\)/
  );
  assert.equal(store.helpers.has('input_boolean.guest_mode'), true);
  assert.deepEqual(lockedIds(await readLock(cwd), 'helper'), ['input_boolean.guest_mode']);
});

test('an entity file for an unknown entity fails not_found when nothing creates it', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'entities'), { recursive: true });
  await writeFile(join(cwd, 'entities', 'light.nonexistent.yaml'), 'aliases: []\n');
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^not_found: entity "light\.nonexistent" does not exist/);
  assert.equal(
    store.events.filter((event) => /\/(create|update|delete|remove)$/.test(event)).length,
    0
  );
});
