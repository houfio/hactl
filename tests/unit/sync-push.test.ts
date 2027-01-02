import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { configHash } from '../../src/apply/store.ts';
import { parseTar } from '../../src/ha/tar.ts';
import { answerManifests, jsonResponse, remoteComponent, saveAsHa } from './helpers.ts';
import {
  automationConfig,
  scriptConfig,
  setup,
  lockPath,
  readLock,
  writeLock,
  lockedIds,
  someHash,
  invalidAutomationWorkspace,
  scriptRow,
  drifted,
  renamedLamp
} from './sync-helpers.ts';

async function divergentAutomation() {
  const configs = new Map<string, unknown>([
    ['automation:evening', saveAsHa('automation', 'evening', automationConfig)]
  ]);
  const { run, cwd, store } = await setup(configs);
  const pulled = await run(['sync', 'pull', 'automation', 'evening']);
  assert.equal(pulled.exitCode, 0, pulled.stderr);
  store.configs.set(
    'automation:evening',
    saveAsHa('automation', 'evening', { ...automationConfig, alias: 'Edited in HA' })
  );
  const file = join(cwd, 'automations', 'evening.yaml');
  await writeFile(file, 'alias: Edited locally\ntrigger: []\naction: []\n');
  return { run, cwd, store, file };
}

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

test('exact push validates selectors offline and never interprets an unknown item as removal', async () => {
  const { run, cwd, ha } = await setup();
  await writeLock(cwd, {});
  for (const result of await Promise.all(
    [
      ['energy', 'preferences'],
      ['statistic', 'foo'],
      ['script', '../escape']
    ].map((args) => run(['sync', 'push', ...args]))
  ))
    assert.equal(result.exitCode, 252, result.stderr);
  assert.match((await run(['sync', 'push', 'script', 'missing'])).stderr, /^not_found:/);
  assert.deepEqual((await run(['sync', 'push', 'script'])).json(), []);
  assert.deepEqual(ha.urls, []);
});

test('targeted push ignores unrelated conflicts and malformed files, and checkpoints only its item', async () => {
  const { run, cwd, store } = await setup(
    new Map([['script:other', saveAsHa('script', 'other', scriptConfig)]])
  );
  await mkdir(join(cwd, 'scripts'));
  const file = join(cwd, 'scripts/one.yaml');
  await writeFile(file, 'alias: One\nsequence: []');
  await writeFile(join(cwd, 'scripts/broken.yaml'), '[');
  const other = { hash: 'a'.repeat(64) };
  await writeLock(cwd, { script: { other } });
  const args = ['sync', 'push', 'script', 'one'];
  const preview = await run([...args, '--dry-run']);
  assert.partialDeepStrictEqual(preview.json(), [{ operation: 'create', id: 'one' }]);
  assert.equal(store.configs.has('script:one'), false);
  assert.equal((await run(args)).exitCode, 0);
  assert.deepEqual((await readLock(cwd))['script']?.['other'], other);
  assert.ok(!store.events.some((e) => e.includes('script:other')));
  assert.deepEqual((await run([...args, '--dry-run'])).json(), []);
  await rm(file);
  assert.partialDeepStrictEqual((await run([...args, '--dry-run'])).json(), [
    { operation: 'delete', id: 'one' }
  ]);
  assert.ok(store.configs.has('script:one'));
  assert.match((await run(['sync', 'push', 'script', 'other'])).stderr, /^conflict:/);
});

test('a selected file edited during validation invalidates both preview and execution', async () => {
  const { run, cwd, ha, store } = await setup();
  await mkdir(join(cwd, 'scripts'));
  const file = join(cwd, 'scripts/one.yaml');
  let edits = 0;
  ha.onCommand = (command) => {
    if (command === 'validate_config') writeFileSync(file, `sequence: []\n# edit ${++edits}\n`);
  };
  await writeFile(file, 'sequence: []\n');
  const args = ['sync', 'push', 'script', 'one', '--force'];
  for (const result of [await run([...args, '--dry-run']), await run(args)]) {
    assert.match(result.stderr, /^conflict: .*changed during sync/);
    assert.equal(result.stdout, '');
  }
  assert.equal(store.configs.size, 0);
  assert.deepEqual(await readdir(cwd), ['scripts']);
});

test('push creates an unlocked file and locks the id', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'scripts'), { recursive: true });
  await writeFile(
    join(cwd, 'scripts', 'wake_up.yaml'),
    'alias: Wake up\nsequence:\n  - action: light.turn_on\n    target:\n      entity_id: light.kitchen\n'
  );
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    { kind: 'script', id: 'wake_up', operation: 'create', local: 'added' }
  ]);
  assert.ok(store.configs.has('script:wake_up'));
  assert.deepEqual(lockedIds(await readLock(cwd), 'script'), ['wake_up']);
});

test('a divergent takeover blocks the whole push unless explicitly forced', async () => {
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
  const before = await readFile(lockPath(cwd));
  const blocked = await run(['sync', 'push']);
  assert.match(
    blocked.stderr,
    /^conflict: .*take_over.*exists in Home Assistant but is not tracked/
  );
  assert.match(blocked.stderr, /--force.*entire batch/);
  assert.deepEqual(await readFile(lockPath(cwd)), before);
  assert.ok(!store.events.some((event) => event.startsWith('POST')));
  const preview = await run(['sync', 'push', '--dry-run', '--force']);
  assert.partialDeepStrictEqual(preview.json(), [
    { id: 'take_over', local: 'added', remote: 'added' },
    { id: 'evening', local: 'modified' }
  ]);
  assert.doesNotMatch(preview.stdout, /conflict/);
  const result = await run(['sync', 'push', '--force']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    { kind: 'script', id: 'take_over', operation: 'update', local: 'added', remote: 'added' },
    { kind: 'automation', id: 'evening', operation: 'update', local: 'modified' }
  ]);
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
  assert.deepEqual(result.json(), [
    { kind: 'automation', id: 'evening', operation: 'delete', local: 'deleted' }
  ]);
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
  assert.deepEqual(result.json(), []);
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

test('a partial HA block validation is not a successful preflight', async () => {
  const { run, cwd, ha, store } = await setup();
  await mkdir(join(cwd, 'automations'));
  await writeFile(join(cwd, 'automations/example.yaml'), 'triggers: []\nactions: []');
  ha.results['validate_config'] = { triggers: { valid: true, error: null } };
  for (const result of [
    await run(['check', '--workspace']),
    await run(['sync', 'push', 'automation', 'example'])
  ]) {
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^ha_error: validate_config returned no result for actions/);
  }
  assert.equal(store.configs.size, 0);
});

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
  assert.partialDeepStrictEqual(automation?.['issues'], [{ target: { id: 'light.nonexistent' } }]);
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
  assert.equal(result.stdout, '');
  fetch.respond = respond;
  store.events.length = 0;
  const retry = await run(['sync', 'push']);
  assert.equal(retry.exitCode, 0, retry.stderr);
  assert.deepEqual(
    store.events.filter((e) => e.startsWith('POST')),
    ['POST script:fails', 'POST script:z_last']
  );
  assert.deepEqual(lockedIds(await readLock(cwd), 'script'), ['a_first', 'fails', 'z_last']);
});

test('push rechecks a component and reports restartRequired', async () => {
  const { run, cwd, ssh, store } = await setup();
  const source = join(cwd, 'custom_components', 'my_int');
  await mkdir(source, { recursive: true });
  await writeFile(join(source, 'a.py'), 'new');
  const live = remoteComponent({ 'a.py': 'old', 'legacy.py': 'x' });
  const desired = remoteComponent({ 'a.py': 'new' });
  await writeLock(cwd, { component: { my_int: live.hash } });
  answerManifests(
    ssh,
    { code: 0, stdout: live.manifestOut },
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
  assert.deepEqual(result.json(), [
    {
      kind: 'component',
      id: 'my_int',
      operation: 'update',
      local: 'modified',
      restartRequired: true
    }
  ]);
  const sent = new Map(parseTar(uploaded!).map((entry) => [entry.path, entry.bytes]));
  const manifest = sent.get('manifest')?.toString('utf8') ?? '';
  assert.doesNotMatch(manifest, /legacy\.py/);
  assert.equal(sent.get('files/a.py')?.toString('utf8'), 'new');
  assert.deepEqual(await readLock(cwd), { component: { my_int: { hash: desired.hash } } });
  // No reload or restart command went over the websocket.
  assert.equal(
    store.events.filter((event) => event.includes('reload') || event.includes('restart')).length,
    0
  );
});

for (const scenario of ['appeared', 'deleted', 'changed'] as const) {
  test(`even forced push stops when a script ${scenario} after planning`, async () => {
    const { cwd, run, store, fetch } = await setup();
    const key = 'script:sample';
    const path = join(cwd, 'scripts');
    await mkdir(path);
    await writeFile(join(path, 'sample.yaml'), 'alias: Local\nsequence: []\n');
    if (scenario !== 'appeared') store.configs.set(key, saveAsHa('script', 'sample', scriptConfig));
    const respond = fetch.respond;
    let reads = 0;
    fetch.respond = (request) => {
      if (
        request.url.endsWith('/script/config/sample') &&
        request.init?.method === 'GET' &&
        ++reads === 2
      ) {
        if (scenario === 'deleted') store.configs.delete(key);
        else
          store.configs.set(
            key,
            saveAsHa('script', 'sample', { ...scriptConfig, alias: 'Late change' })
          );
      }
      return respond(request);
    };
    const result = await run([
      'sync',
      'push',
      ...(scenario === 'changed' ? ['script', 'sample'] : []),
      '--force'
    ]);
    assert.match(result.stderr, /^conflict: .*after 0 completed.*after planning/);
    assert.equal(reads, 2);
    assert.ok(!store.events.some((e) => e.startsWith('POST')));
    assert.deepEqual(await readdir(cwd), ['scripts']);
  });
}

test('lost create reply is uncertain; retry adopts without a second write', async () => {
  const { run, cwd, store, fetch } = await setup();
  await mkdir(join(cwd, 'scripts'));
  await writeFile(join(cwd, 'scripts', 'sample.yaml'), 'alias: Local\nsequence: []\n');
  const respond = fetch.respond;
  fetch.respond = async (request) => {
    const response = await respond(request);
    if (request.init?.method === 'POST' && request.url.endsWith('/script/config/sample'))
      throw new TypeError('lost reply');
    return response;
  };
  const result = await run(['sync', 'push', 'script', 'sample']);
  assert.match(result.stderr, /^unreachable: .*outcome uncertain.*sync status/);
  assert.deepEqual(await readdir(cwd), ['scripts']);
  assert.deepEqual((await run(['sync', 'status'])).json(), [
    { kind: 'script', id: 'sample', local: 'added', remote: 'added', same: true }
  ]);
  assert.deepEqual((await run(['sync', 'push', 'script', 'sample'])).json(), [
    { kind: 'script', id: 'sample', operation: 'lock', local: 'added', remote: 'added', same: true }
  ]);
  assert.equal(store.events.filter((e) => e === 'POST script:sample').length, 1);
  assert.deepEqual(lockedIds(await readLock(cwd), 'script'), ['sample']);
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

test('push refuses to write over an automation edited in the UI', async () => {
  const { run, cwd, store, file } = await divergentAutomation();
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

test('push leaves a helper deleted in the UI alone and --force re-creates it', async () => {
  const { run, cwd, store } = await setup();
  store.helpers.set('input_boolean.guest_mode', {
    id: 'guest_mode',
    domain: 'input_boolean',
    settings: { id: 'guest_mode', name: 'Guest mode' }
  });
  await run(['sync', 'pull', 'helper', 'input_boolean.guest_mode']);
  store.helpers.delete('input_boolean.guest_mode');
  const result = await run(['sync', 'push']);
  assert.deepEqual(result.json(), [
    { kind: 'helper', id: 'input_boolean.guest_mode', operation: 'skip', remote: 'deleted' }
  ]);
  assert.equal(store.helpers.has('input_boolean.guest_mode'), false);
  assert.deepEqual(lockedIds(await readLock(cwd), 'helper'), ['input_boolean.guest_mode']);
  const forced = await run(['sync', 'push', '--force']);
  assert.equal(forced.exitCode, 0, forced.stderr);
  assert.equal(store.helpers.has('input_boolean.guest_mode'), true);
});

test('push --force writes over an automation edited in the UI', async () => {
  const { run, cwd, store } = await divergentAutomation();
  const result = await run(['sync', 'push', '--force']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    {
      kind: 'automation',
      id: 'evening',
      operation: 'update',
      local: 'modified',
      remote: 'modified'
    }
  ]);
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
  assert.deepEqual(result.json(), [
    {
      kind: 'automation',
      id: 'evening',
      operation: 'lock',
      local: 'modified',
      remote: 'modified',
      same: true
    }
  ]);
  // The lock now records the shared state, so a later push does not flag it.
  const lock = await readLock(cwd);
  assert.deepEqual(lock['automation']?.['evening'], { hash: configHash(same) });
});

test('push --dry-run marks a conflicting operation with conflict: true', async () => {
  const { run, cwd, store } = await divergentAutomation();
  const lockBefore = await readFile(lockPath(cwd), 'utf8');
  const result = await run(['sync', 'push', '--dry-run']);
  assert.equal(result.exitCode, 0, result.stderr);
  const preview = result.json() as Record<string, unknown>[];
  assert.equal(preview.length, 1);
  assert.equal(preview[0]!['conflict'], true);
  assert.equal(preview[0]!['operation'], 'update');
  assert.equal(await readFile(lockPath(cwd), 'utf8'), lockBefore);
  assert.equal(store.events.filter((event) => event.startsWith('POST')).length, 0);
});

test('an entity file whose name is not an entity id fails config_error without contacting HA', async () => {
  const { run, cwd, ha, fetch } = await setup();
  await mkdir(join(cwd, 'entities'), { recursive: true });
  await writeFile(join(cwd, 'entities', 'kitchen.yaml'), 'name: Kitchen\n');
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^config_error: "entities\/kitchen\.yaml"/);
  assert.equal(fetch.requests.length, 0);
  assert.equal(ha.urls.length, 0);
});

test('push writes floors, labels, areas, helpers and their entities in order', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'floors'), { recursive: true });
  await writeFile(join(cwd, 'floors', 'loft.yaml'), 'name: Loft\n');
  await mkdir(join(cwd, 'labels'), { recursive: true });
  await writeFile(join(cwd, 'labels', 'quiet.yaml'), 'name: Quiet\n');
  await mkdir(join(cwd, 'areas'), { recursive: true });
  await writeFile(
    join(cwd, 'areas', 'office.yaml'),
    'name: Office\nfloor: loft\nlabels:\n  - quiet\n'
  );
  await mkdir(join(cwd, 'helpers'), { recursive: true });
  await writeFile(join(cwd, 'helpers', 'input_boolean.guest_mode.yaml'), 'name: Guest mode\n');
  await mkdir(join(cwd, 'entities'), { recursive: true });
  await writeFile(
    join(cwd, 'entities', 'input_boolean.guest_mode.yaml'),
    'area: office\nlabels:\n  - quiet\n'
  );
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  const writes = store.events.filter((event) =>
    /config\/(floor|label|area|entity)_registry\/(create|update)|input_boolean\/create/.test(event)
  );
  assert.deepEqual(writes, [
    'ws config/floor_registry/create',
    'ws config/label_registry/create',
    'ws config/area_registry/create',
    'ws input_boolean/create',
    'ws config/entity_registry/update'
  ]);
  const entity = store.entities.find((e) => e['entity_id'] === 'input_boolean.guest_mode');
  assert.equal(entity?.['area_id'], 'office');
  assert.deepEqual(entity?.['labels'], ['quiet']);
  const lock = await readLock(cwd);
  assert.deepEqual(lockedIds(lock, 'entity'), ['input_boolean.guest_mode']);
  assert.equal(typeof lock['entity']?.['input_boolean.guest_mode']?.['id'], 'string');
});

test('apply and push converge on the same form after removing a field', async () => {
  const { run, cwd, store } = await setup();
  await run(['sync', 'pull', 'entity', 'sensor.hall_temp']);
  const file = join(cwd, 'entities', 'sensor.hall_temp.yaml');
  const before = await readFile(file, 'utf8');
  assert.match(before, /name: Hall temperature\n/);
  const edited = before.replace('name: Hall temperature\n', '');
  await writeFile(file, edited);
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  const entry = store.entities.find((e) => e['entity_id'] === 'sensor.hall_temp');
  assert.equal(entry?.['name'], undefined);
  const other = await setup();
  const applied = await other.run(['apply', 'entity', 'sensor.hall_temp', '--file', '-'], edited);
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.equal(
    (await readLock(cwd))['entity']?.['sensor.hall_temp']?.hash,
    JSON.parse(applied.stdout).hash
  );
});

test('entityId in a sync file fails config_error without contacting HA', async () => {
  const { run, cwd, ha, fetch } = await setup();
  await mkdir(join(cwd, 'entities'), { recursive: true });
  await writeFile(join(cwd, 'entities', 'light.lamp.yaml'), 'entityId: light.reading_lamp\n');
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /config_error: "entities\/light\.lamp\.yaml" sets entityId/);
  assert.match(result.stderr, /hactl apply entity/);
  assert.match(result.stderr, /hactl sync pull/);
  assert.equal(fetch.requests.length, 0);
  assert.equal(ha.urls.length, 0);
});

test('a workspace from before complete files stays unchanged, except where a setting was missing', async () => {
  const { run, cwd, store } = await setup();
  store.labels.push({ label_id: 'lights', name: 'Lights' });
  store.areas.find((a) => a['area_id'] === 'hall')!['temperature_entity_id'] = 'sensor.hall_temp';
  const files = {
    'entities/light.kitchen': 'labels: [lights]\naliases: []\n',
    'entities/sensor.unused': 'labels: []\naliases: []\n',
    'areas/hall': 'name: Hall\nfloor: ground\naliases: []\nlabels: []\n'
  };
  const hash = (path: keyof typeof files) => ({ hash: configHash(parse(files[path])) });
  await mkdir(join(cwd, 'entities'));
  await mkdir(join(cwd, 'areas'));
  for (const [path, text] of Object.entries(files))
    // eslint-disable-next-line no-await-in-loop -- A few small files.
    await writeFile(join(cwd, `${path}.yaml`), text);
  const id = (entity: string) =>
    String(store.entities.find((e) => e['entity_id'] === entity)!['id']);
  await writeLock(cwd, {
    area: { hall: hash('areas/hall') },
    entity: {
      'light.kitchen': { ...hash('entities/light.kitchen'), id: id('light.kitchen') },
      'sensor.unused': { ...hash('entities/sensor.unused'), id: id('sensor.unused') }
    }
  });
  const changed = [
    { kind: 'area', id: 'hall', operation: 'skip', remote: 'modified' },
    { kind: 'entity', id: 'sensor.unused', operation: 'skip', remote: 'modified' }
  ];
  assert.deepEqual((await run(['sync', 'push'])).json(), changed);
  assert.deepEqual(
    (await run(['sync', 'pull'])).json(),
    changed.map((row) => Object.assign({}, row, { operation: 'update' }))
  );
  assert.equal(
    await readFile(join(cwd, 'entities/light.kitchen.yaml'), 'utf8'),
    files['entities/light.kitchen']
  );
  assert.match(
    await readFile(join(cwd, 'areas/hall.yaml'), 'utf8'),
    /temperatureEntity: sensor\.hall_temp/
  );
  assert.deepEqual((await run(['sync', 'status'])).json(), []);
});

test('changing integration to false in a pulled file enables the entity on push', async () => {
  const { run, cwd, store } = await setup();
  const entity = store.entities.find((e) => e['entity_id'] === 'sensor.unused')!;
  store.entries.find((e) => e['entry_id'] === entity['config_entry_id'])!['supports_unload'] =
    false;
  await run(['sync', 'pull', 'entity', 'sensor.unused']);
  assert.deepEqual((await run(['sync', 'push'])).json(), []);
  const path = join(cwd, 'entities/sensor.unused.yaml');
  const text = await readFile(path, 'utf8');
  await writeFile(path, text.replace('disabled: integration', 'disabled: false'));
  assert.deepEqual((await run(['sync', 'push'])).json(), [
    {
      kind: 'entity',
      id: 'sensor.unused',
      operation: 'update',
      local: 'modified',
      restartRequired: true
    }
  ]);
  assert.equal(entity['disabled_by'] ?? null, null);
  // Switching off its config entry must not turn into a change of the file.
  entity['disabled_by'] = 'config_entry';
  assert.deepEqual((await run(['sync', 'status'])).json(), []);
});

test('a pulled floor, label, area, device and entity push back unchanged', async () => {
  const { run, store } = await setup();
  const targets: [string, string][] = [
    ['floor', 'attic'],
    ['label', 'night'],
    ['area', 'kitchen'],
    ['device', 'dev-kitchen'],
    ['entity', 'sensor.hall_temp']
  ];
  /* eslint-disable no-await-in-loop -- Sequential pulls build the workspace. */
  for (const [kind, id] of targets) {
    const pulled = await run(['sync', 'pull', kind, id]);
    assert.equal(pulled.exitCode, 0, `${kind}: ${pulled.stderr}`);
  }
  /* eslint-enable no-await-in-loop */
  const pushed = await run(['sync', 'push']);
  assert.equal(pushed.exitCode, 0, pushed.stderr);
  assert.deepEqual(pushed.json(), []);
  assert.equal(
    store.events.filter((event) => /\/(create|update|delete|remove)$/.test(event)).length,
    0
  );
});

test('push stops with ha_error when HA creates an area under another id', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'floors'), { recursive: true });
  await writeFile(join(cwd, 'floors', 'loft.yaml'), 'name: Loft\n');
  await mkdir(join(cwd, 'areas'), { recursive: true });
  await writeFile(join(cwd, 'areas', 'guest.yaml'), 'name: Guest Room\n');
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(
    result.stderr,
    /ha_error: sync push failed at area "guest" after 1 completed operation\(s\): area "guest" was created as "guest_room"/
  );
  assert.match(result.stderr, /Rename "areas\/guest\.yaml"/);
  assert.equal(
    store.areas.some((a) => a['area_id'] === 'guest_room'),
    true
  );
  const lock = await readLock(cwd);
  assert.deepEqual(lockedIds(lock, 'floor'), ['loft']);
  assert.equal(lock['area'], undefined);
  // Renaming the file to the assigned id takes the item over as a no-op.
  await rm(join(cwd, 'areas', 'guest.yaml'));
  await writeFile(join(cwd, 'areas', 'guest_room.yaml'), 'name: Guest Room\n');
  const retry = await run(['sync', 'push']);
  assert.equal(retry.exitCode, 0, retry.stderr);
  assert.deepEqual(retry.json(), [
    {
      kind: 'area',
      id: 'guest_room',
      operation: 'lock',
      local: 'added',
      remote: 'added',
      same: true
    }
  ]);
  assert.deepEqual(lockedIds(await readLock(cwd), 'area'), ['guest_room']);
});

test('push sends local changes past items that changed only in HA, and pull then fetches those', async () => {
  const { run, cwd, alias } = await drifted();
  const base = (await readLock(cwd))['script'];
  const expected = [
    scriptRow('gone', { operation: 'skip', remote: 'deleted' }),
    scriptRow('mine', { operation: 'update', local: 'modified' }),
    scriptRow('theirs', { operation: 'skip', remote: 'modified' })
  ];
  const preview = (await run(['sync', 'push', '--dry-run'])).json();
  assert.partialDeepStrictEqual(preview, expected);
  assert.deepEqual((await run(['sync', 'push'])).json(), expected);
  assert.deepEqual(['mine', 'theirs', 'gone'].map(alias), ['Mine', 'Theirs', undefined]);
  const lock = (await readLock(cwd))['script'];
  assert.deepEqual([lock?.['theirs'], lock?.['gone']], [base?.['theirs'], base?.['gone']]);
  assert.deepEqual((await run(['sync', 'pull'])).json(), [
    scriptRow('gone', { operation: 'delete', remote: 'deleted' }),
    scriptRow('theirs', { operation: 'update', remote: 'modified' })
  ]);
  assert.deepEqual((await run(['sync', 'status'])).json(), []);
});

test('push --force makes HA match files whose item changed only in HA', async () => {
  const { run, alias } = await drifted();
  const expected = [
    scriptRow('gone', { operation: 'create', remote: 'deleted' }),
    scriptRow('mine', { operation: 'update', local: 'modified' }),
    scriptRow('theirs', { operation: 'update', remote: 'modified' })
  ];
  const preview = await run(['sync', 'push', '--force', '--dry-run']);
  assert.partialDeepStrictEqual(preview.json(), expected);
  assert.doesNotMatch(preview.stdout, /conflict/);
  assert.deepEqual((await run(['sync', 'push', '--force'])).json(), expected);
  assert.deepEqual(['mine', 'theirs', 'gone'].map(alias), ['Mine', 'Old', 'Old']);
  assert.deepEqual((await run(['sync', 'status'])).json(), []);
});

test('one item changed on both sides blocks the whole push', async () => {
  const { run, edit, alias } = await drifted();
  await edit('theirs', 'Both');
  const result = await run(['sync', 'push']);
  assert.match(
    result.stderr,
    /^conflict: push blocked: script "theirs" \(modified here, modified in Home Assistant\)\n/
  );
  assert.equal(result.stdout, '');
  assert.equal(alias('mine'), 'Old');
  const check = (await run(['check', '--workspace'])).json();
  assert.partialDeepStrictEqual(check, {
    valid: false,
    issues: [{ id: 'theirs', code: 'conflict' }]
  });
});

test('push skips an unedited file of an entity renamed in HA, also with --force', async () => {
  const { run, cwd } = await renamedLamp();
  const before = await readLock(cwd);
  for (const flags of [[], ['--force']])
    // eslint-disable-next-line no-await-in-loop -- Both runs share one workspace.
    assert.deepEqual((await run(['sync', 'push', ...flags])).json(), [
      {
        kind: 'entity',
        id: 'light.lamp',
        operation: 'skip',
        remote: 'renamed',
        newId: 'light.reading_lamp'
      }
    ]);
  assert.deepEqual(await readLock(cwd), before);
});

test('an item that moved to YAML counts as changed in HA and does not block others', async () => {
  const { run, store, edit, alias } = await drifted();
  const id = 'input_boolean.guest';
  store.helpers.set(id, {
    domain: 'input_boolean',
    id: 'guest',
    settings: { id: 'guest', name: 'Guest' }
  });
  await run(['sync', 'pull', 'helper', id]);
  store.helpers.delete(id);
  store.pushState(id, 'off');
  store.entities.push({
    entity_id: id,
    id: 'e-guest',
    platform: 'input_boolean',
    unique_id: 'guest',
    labels: [],
    aliases: []
  });
  await edit('theirs', 'Theirs');
  const moved = { kind: 'helper', id, remote: 'modified' };
  assert.deepEqual((await run(['sync', 'status', 'helper'])).json(), [moved]);
  const pushed = (await run(['sync', 'push'])).json();
  assert.partialDeepStrictEqual(pushed, [{ ...moved, operation: 'skip' }]);
  assert.equal(alias('mine'), 'Mine');
  assert.match((await run(['sync', 'push', '--force'])).stderr, /^conflict: .*defined in YAML/);
});

test('push refuses, even with --force, an entity renamed in HA', async () => {
  const { run, cwd, store } = await renamedLamp();
  await writeFile(join(cwd, 'entities', 'light.lamp.yaml'), 'name: My lamp\n');
  assert.match(
    (await run(['sync', 'push', 'entity', 'light.lamp', '--force'])).stderr,
    /^conflict: .*renamed/
  );
  const result = await run(['sync', 'push', '--force']);
  assert.equal(result.exitCode, 1);
  assert.match(
    result.stderr,
    /^conflict: entity "light\.lamp" was renamed to "light\.reading_lamp" in Home Assistant/
  );
  assert.match(result.stderr, /hactl sync pull/);
  assert.equal(store.events.filter((event) => /registry\/(update|remove)/.test(event)).length, 0);
  // The lock still maps the old id.
  assert.equal((await readLock(cwd))['entity']?.['light.lamp']?.['id'], 'e9');
});

test('a locked entity HA no longer has is skipped, and --force cannot bring it back', async () => {
  const { run, store } = await setup();
  await run(['sync', 'pull', 'entity', 'sensor.hall_temp']);
  const index = store.entities.findIndex((e) => e['entity_id'] === 'sensor.hall_temp');
  store.entities.splice(index, 1);
  const result = await run(['sync', 'push']);
  assert.deepEqual(result.json(), [
    { kind: 'entity', id: 'sensor.hall_temp', operation: 'skip', remote: 'deleted' }
  ]);
  const forced = await run(['sync', 'push', '--force']);
  assert.match(
    forced.stderr,
    /^conflict: entity "sensor\.hall_temp" no longer exists in Home Assistant/
  );
  assert.equal(store.events.filter((event) => /registry\/(update|remove)/.test(event)).length, 0);
});

test('a locked entity without a file fails push with config_error', async () => {
  const { run, cwd, store } = await setup();
  await run(['sync', 'pull', 'entity', 'sensor.hall_temp']);
  await rm(join(cwd, 'entities', 'sensor.hall_temp.yaml'));
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^config_error: entity "sensor\.hall_temp" is locked/);
  assert.match(result.stderr, /remove "sensor\.hall_temp" from the entity lock/);
  assert.equal(store.events.filter((event) => /registry\/(update|remove)/.test(event)).length, 0);
});

test('a locked device gone on both sides only drops its lock entry', async () => {
  const { run, cwd, store } = await setup();
  await writeLock(cwd, { device: { 'dev-gone': someHash } });
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    {
      kind: 'device',
      id: 'dev-gone',
      operation: 'lock',
      local: 'deleted',
      remote: 'deleted',
      same: true
    }
  ]);
  assert.deepEqual(await readLock(cwd), {});
  assert.equal(
    store.events.filter((event) => /registry\/(update|delete|remove)/.test(event)).length,
    0
  );
});
