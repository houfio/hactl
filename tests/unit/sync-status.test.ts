import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { candidates } from '../../src/sync/candidates.ts';
import { changesOf } from '../../src/sync/changes.ts';
import { withWorkspace } from '../../src/sync/guard.ts';
import { tempDir } from '../temp-dir.ts';
import { saveAsHa } from './fake-ha.ts';
import { setup as baseSetup, syncFolder } from './helpers.ts';
import {
  automationConfig,
  scriptConfig,
  setup,
  lockPath,
  readLock,
  writeLock,
  lockedIds,
  someHash,
  scripts,
  invalidAutomationWorkspace,
  scriptRow,
  drifted,
  renamedLamp
} from './sync-helpers.ts';

test('exact read selection snapshots only the requested file or deletion', async () => {
  const cwd = await tempDir();
  const select = (kind: 'energy' | 'script', id: string) =>
    withWorkspace(
      cwd,
      { readOnly: true },
      async (workspace) => (await candidates(workspace, { kind, ids: [id] })).ops
    );
  await writeFile(join(cwd, 'energy.yaml'), '{}');
  await symlink(cwd, join(cwd, 'scripts'));
  assert.equal((await select('energy', 'preferences'))[0]?.type, 'file');
  assert.deepEqual((await readdir(cwd)).sort(), ['energy.yaml', 'scripts']);
  await assert.rejects(select('script', 'example'), /not a directory/);
  await rm(join(cwd, 'scripts'));
  await writeLock(cwd, { script: { example: 'a'.repeat(64) } });
  assert.deepEqual(await select('script', 'example'), [
    { kind: 'script', id: 'example', type: 'missing' }
  ]);
  await writeFile(join(cwd, '.hactl-sync.guard'), 'other');
  await assert.rejects(select('script', 'example'), /busy/);
});

test('changes describe each side against the last sync, in every combination', () => {
  for (const [base, local, live, expected] of [
    [undefined, 'a', undefined, { local: 'added' }],
    [undefined, undefined, 'a', { remote: 'added' }],
    [undefined, 'a', 'a', { local: 'added', remote: 'added', same: true }],
    [undefined, 'a', 'b', { local: 'added', remote: 'added' }],
    ['a', 'a', 'a', {}],
    ['a', 'b', 'a', { local: 'modified' }],
    ['a', undefined, 'a', { local: 'deleted' }],
    ['a', 'a', 'b', { remote: 'modified' }],
    ['a', 'a', undefined, { remote: 'deleted' }],
    ['a', 'b', 'b', { local: 'modified', remote: 'modified', same: true }],
    ['a', 'b', 'c', { local: 'modified', remote: 'modified' }],
    ['a', 'b', undefined, { local: 'modified', remote: 'deleted' }],
    ['a', undefined, 'b', { local: 'deleted', remote: 'modified' }],
    ['a', undefined, undefined, { local: 'deleted', remote: 'deleted', same: true }]
  ] as const)
    assert.deepEqual(changesOf(base, live, local), expected);
});

test('status scopes HA reads, ignores comments and never establishes ownership', async () => {
  const { run, cwd, ha, store, ssh } = await setup(
    new Map([['script:wake_up', saveAsHa('script', 'wake_up', scriptConfig)]])
  );
  assert.match((await run(['sync', 'status'])).stderr, /^config_error/);
  assert.equal(ha.urls.length, 0);
  await mkdir(join(cwd, 'scripts'));
  const file = join(cwd, 'scripts', 'wake_up.yaml');
  await writeFile(file, JSON.stringify(scriptConfig));
  const args = ['sync', 'status', 'script', 'wake_up'];
  assert.deepEqual((await run(args)).json(), [
    { kind: 'script', id: 'wake_up', local: 'added', remote: 'added', same: true }
  ]);
  assert.deepEqual(await readdir(cwd), ['scripts']);
  await run(['sync', 'pull', 'script', 'wake_up']);
  await mkdir(join(cwd, 'custom_components', 'demo'), { recursive: true });
  const lock = await readFile(lockPath(cwd));
  await writeFile(file, `# comment\n${JSON.stringify(scriptConfig)}`);
  assert.deepEqual((await run(args)).json(), []);
  assert.deepEqual((await run([...args, '--all'])).json(), [{ kind: 'script', id: 'wake_up' }]);
  assert.equal(ssh.calls.length, 0);
  assert.equal(store.events.filter((x) => x.startsWith('POST')).length, 0);
  assert.deepEqual(await readFile(lockPath(cwd)), lock);
  assert.match((await run(['sync', 'status', 'script', 'unknown'])).stderr, /^not_found/);
  assert.deepEqual((await run(['sync', 'status', 'automation'])).json(), []);
});

test('writer guard refuses overlap and external changes, then releases on failure', async () => {
  const { cwd, run } = await setup();
  await writeLock(cwd, {});
  await assert.rejects(
    withWorkspace(cwd, { readOnly: false }, async () => {
      for (const args of [
        ['status'],
        ['forget', 'script', 'one', '--force'],
        ['push', 'script', 'one', '--force'],
        ['push', 'script', 'one', '--dry-run']
      ]) {
        // eslint-disable-next-line no-await-in-loop -- Exercise both paths under one guard.
        assert.match((await run(['sync', ...args])).stderr, /^conflict: workspace busy/);
      }
      await writeFile(lockPath(cwd), '{"version":1,"items":{}}\n');
    }),
    /changed during sync/
  );
  assert.deepEqual(await readdir(cwd), ['hactl-lock.json']);
});

test('a guard left by a stopped process blocks nothing, and only one writer takes it over', async () => {
  const { run, cwd } = await setup(scripts('one'));
  const guard = join(cwd, '.hactl-sync.guard');
  const stopped = spawnSync(process.execPath, ['--version']).pid;
  const abandoned = `${stopped} ${hostname()} id`;
  await writeFile(guard, abandoned);
  const preview = await run(['sync', 'pull', 'script', 'one', '--dry-run']);
  assert.equal(preview.exitCode, 0, preview.stderr);
  assert.equal(await readFile(guard, 'utf8'), abandoned);
  const pulled = await run(['sync', 'pull', 'script', 'one']);
  assert.equal(pulled.exitCode, 0, pulled.stderr);
  assert.deepEqual((await readdir(cwd)).sort(), ['hactl-lock.json', 'scripts']);

  await writeFile(guard, abandoned);
  let active = 0;
  const attempts = await Promise.allSettled(
    Array.from({ length: 20 }, () =>
      withWorkspace(cwd, { readOnly: false }, async () => {
        assert.equal(++active, 1);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active--;
      })
    )
  );
  assert.ok(attempts.some(({ status }) => status === 'fulfilled'));
  for (const attempt of attempts)
    if (attempt.status === 'rejected') assert.match(String(attempt.reason), /workspace busy/);
  assert.deepEqual((await readdir(cwd)).sort(), ['hactl-lock.json', 'scripts']);
});

test('a guard of a running process, another machine or unknown origin still blocks', async () => {
  const { run, cwd } = await setup(scripts('one'));
  const stopped = spawnSync(process.execPath, ['--version']).pid;
  const guard = join(cwd, '.hactl-sync.guard');
  /* eslint-disable no-await-in-loop -- One guard at a time. */
  for (const content of [
    `${process.pid} ${hostname()} id`,
    `${stopped} another-machine id`,
    `${stopped} id`,
    ''
  ]) {
    await writeFile(guard, content);
    for (const flag of ['--force', '--dry-run']) {
      const result = await run(['sync', 'pull', 'script', 'one', flag]);
      assert.match(result.stderr, /^conflict: workspace busy/);
    }
    assert.equal(await readFile(guard, 'utf8'), content);
  }
  /* eslint-enable no-await-in-loop */
});

test('a writer leaves other workspaces alone', async () => {
  const { cwd } = await setup();
  const other = await tempDir();
  await withWorkspace(cwd, { readOnly: false }, async () => {
    await withWorkspace(other, { readOnly: false }, async () => {});
  });
});

test('forget refuses malformed input and symlinks, then cancels a missing-file deletion', async () => {
  const { cwd, run } = await setup();
  const path = join(cwd, 'scripts', 'sample.yaml');
  await mkdir(join(cwd, 'scripts'));
  await writeLock(cwd, { script: { sample: someHash } });
  const args = ['sync', 'forget', 'script', 'sample', '--force'];
  await writeFile(path, '[broken');
  assert.match((await run(args)).stderr, /^config_error/);
  await rm(path);
  await symlink(lockPath(cwd), path);
  assert.match((await run(args)).stderr, /^config_error/);
  await rm(path);
  assert.deepEqual((await run(args)).json(), [
    {
      kind: 'script',
      id: 'sample',
      operation: 'forget',
      local: 'deleted'
    }
  ]);
  assert.deepEqual(await readLock(cwd), {});
});

test('status reports renamed paths, not two unrelated HA items', async () => {
  const { run, cwd } = await renamedLamp();
  await writeFile(join(cwd, 'entities', 'light.reading_lamp.yaml'), 'name: Other\n');
  assert.deepEqual((await run(['sync', 'status', 'entity', 'light.lamp'])).json(), [
    {
      kind: 'entity',
      id: 'light.lamp',
      remote: 'renamed',
      newId: 'light.reading_lamp',
      occupied: true
    }
  ]);
});

test('forget previews offline, protects edits and prevents the next push from deleting HA', async () => {
  const { run, cwd, ha, store } = await setup(
    new Map([['script:wake_up', saveAsHa('script', 'wake_up', scriptConfig)]])
  );
  await run(['sync', 'pull', 'script', 'wake_up']);
  const connections = ha.urls.length;
  const file = join(cwd, 'scripts', 'wake_up.yaml');
  const args = ['sync', 'forget', 'script', 'wake_up'];
  await writeFile(file, 'alias: Changed\nsequence: []\n');
  assert.match((await run(args)).stderr, /^conflict/);
  assert.deepEqual((await run([...args, '--dry-run', '--force'])).json(), [
    {
      kind: 'script',
      id: 'wake_up',
      operation: 'forget',
      local: 'modified'
    }
  ]);
  assert.ok((await readLock(cwd))['script']);
  assert.equal((await run([...args, '--force'])).exitCode, 0);
  assert.deepEqual(await readdir(join(cwd, 'scripts')), []);
  assert.deepEqual(await readLock(cwd), {});
  assert.equal(ha.urls.length, connections);
  assert.match((await run(args)).stderr, /^not_found/);
  assert.equal((await run(['sync', 'push'])).exitCode, 0);
  assert.ok(store.configs.has('script:wake_up'));
});

test('status, pull and push preview read entities and registries in one request each', async () => {
  const { run, ha } = await setup();
  const ids = ['light.kitchen', 'sensor.hall_temp', 'switch.hidden_plug'];
  const sent = async (...args: string[]) => {
    const before = ha.sent.length;
    const result = await run(['sync', ...args]);
    assert.equal(result.exitCode, 0, result.stderr);
    return ha.sent
      .slice(before)
      .map((message) => String(message['type']))
      .filter((type) => /_registry\/(get|list)/.test(type) && !/area|label/.test(type));
  };
  const bulk = ['config/entity_registry/get_entries'];
  assert.deepEqual(await sent('pull', 'entity', ...ids), bulk);
  assert.deepEqual(await sent('pull'), bulk);
  assert.deepEqual(await sent('status'), bulk);
  assert.deepEqual(await sent('push', '--dry-run'), bulk);
  assert.deepEqual(await sent('pull', 'device', 'dev-kitchen', 'dev-plug'), [
    'config/device_registry/list'
  ]);
});

test('forgetting several items checks all of them before removing any', async () => {
  const { run, cwd, ha } = await setup(scripts('a', 'b', 'c'));
  await run(['sync', 'pull', 'script', 'a', 'b', 'c']);
  const connections = ha.urls.length;
  const file = join(cwd, 'scripts', 'b.yaml');
  const original = await readFile(file);
  await writeFile(file, 'alias: Mine\nsequence: []\n');
  const forget = ['sync', 'forget', 'script'];
  assert.match(
    (await run([...forget, 'a', 'b', 'nope'])).stderr,
    /^conflict: 2 of 3 items refused, nothing was changed: .*b\.yaml" has local edits; .*"nope" is not tracked/
  );
  assert.deepEqual(lockedIds(await readLock(cwd), 'script'), ['a', 'b', 'c']);
  await writeFile(file, original);
  assert.deepEqual((await run([...forget, 'a', 'b'])).json(), [
    { kind: 'script', id: 'a', operation: 'forget' },
    { kind: 'script', id: 'b', operation: 'forget' }
  ]);
  assert.deepEqual(await readdir(join(cwd, 'scripts')), ['c.yaml']);
  assert.deepEqual(lockedIds(await readLock(cwd), 'script'), ['c']);
  assert.equal(ha.urls.length, connections);
});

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

test('neither pull nor push follows a kind folder outside the workspace', async () => {
  const { run, cwd } = await setup();
  const outside = await tempDir();
  await symlink(outside, join(cwd, 'scripts'), 'dir');
  const push = await run(['sync', 'push']);
  const pull = await run(['sync', 'pull', 'script', 'sample']);
  for (const result of [push, pull]) assert.match(result.stderr, /^config_error: "scripts"/);
  assert.deepEqual(await readdir(outside), []);
});

test('files outside the kind folders are ignored', async () => {
  const { run, cwd } = await setup();
  await writeFile(join(cwd, 'README.md'), '# notes\n');
  await mkdir(join(cwd, '.git'));
  await writeFile(join(cwd, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  await writeLock(cwd, {});
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), []);
});

test('a malformed lock fails config_error without contacting HA', async () => {
  const { run, cwd, ha, fetch } = await setup();
  /* eslint-disable no-await-in-loop -- Each malformed lock is checked on its own. */
  for (const body of [
    'not json',
    '[]',
    '{"snapshot": ["x"]}',
    // The previous flat format: no version.
    `{"automation": {"a": "${someHash}"}}`,
    '{"version": 1}',
    '{"version": 1, "items": ["a"]}',
    '{"version": 1, "items": {}, "extra": 1}',
    '{"version": 1, "items": {"bogus": {}}}',
    '{"version": 1, "items": {"automation": ["a", "a"]}}',
    '{"version": 1, "items": {"automation": "a"}}',
    `{"version": 1, "items": {"automation": {"a b": {"hash": "${someHash}"}}}}`,
    `{"version": 1, "items": {"automation": {"a": "deadbeef"}}}`,
    `{"version": 1, "items": {"automation": {"a": {"hash": "deadbeef"}}}}`,
    `{"version": 1, "items": {"automation": {"a": {"hash": "${someHash}", "other": 1}}}}`,
    `{"version": 1, "items": {"automation": {"a": {"hash": "${someHash}", "id": "x"}}}}`,
    `{"version": 1, "items": {"helper": {"input_boolean": {"hash": "${someHash}"}}}}`,
    `{"version": 1, "items": {"entity": {"light.kitchen": {"hash": "${someHash}"}}}}`,
    `{"version": 1, "items": {"entity": {"light.kitchen": {"hash": "${someHash}", "id": ""}}}}`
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

test('a lock from a newer hactl fails config_error naming the version', async () => {
  const { run, cwd, ha, fetch } = await setup();
  await writeFile(lockPath(cwd), '{"version": 2, "items": {}}');
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^config_error: hactl-lock\.json version 2 is not supported/);
  assert.equal(ha.urls.length, 0);
  assert.equal(fetch.requests.length, 0);
});

test('workspace check collects independent parse, native and ownership failures without deploying', async () => {
  const { run, cwd, store } = await setup();
  await invalidAutomationWorkspace(cwd, store);
  await writeFile(join(cwd, 'helpers/input_number.level.yaml'), 'bad: [private');
  await writeFile(join(cwd, 'helpers/input_boolean.guest_mode.yaml'), 'not a mapping');
  store.configs.set('script:local', saveAsHa('script', 'local', scriptConfig));
  await mkdir(join(cwd, 'scripts'));
  await writeFile(join(cwd, 'scripts/local.yaml'), 'alias: Replacement\nsequence: []');
  const before = await readFile(lockPath(cwd), 'utf8');
  const args = ['check', '--workspace'];
  const result = await run(args);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /private|light.nonexistent/);
  assert.match(result.stdout, /at line \d+, column \d+/);
  const report = JSON.parse(result.stdout);
  assert.equal(report.checked, 4);
  assert.equal(report.valid, false);
  assert.partialDeepStrictEqual(report.issues, [
    { file: 'automations/bad.yaml', path: 'actions[0].repeat.alias', code: 'config_invalid' },
    { file: 'helpers/input_boolean.guest_mode.yaml', code: 'config_error' },
    { file: 'helpers/input_number.level.yaml', code: 'config_error' },
    { file: 'scripts/local.yaml', code: 'conflict' }
  ]);
  const strict = await run([...args, '--strict']);
  assert.equal(strict.stdout, '');
  assert.match(strict.stderr, /^config_invalid:.*automations\/bad.*scripts\/local/);
  assert.equal(await readFile(lockPath(cwd), 'utf8'), before);
  assert.equal(
    store.events.some((event) => /POST|check_config|\/(create|update|delete)$/.test(event)),
    false
  );
});

test('workspace checks unchanged dashboards against proposed providers and do not invent misses', async () => {
  const { run, cwd, store, ha } = await setup();
  store.addDashboard('guest-room', {
    title: 'Guest',
    body: { views: [{ cards: [{ entity: 'input_boolean.guest' }] }] }
  });
  assert.equal((await run(['sync', 'pull', 'dashboard', 'guest-room'])).exitCode, 0);
  await mkdir(join(cwd, 'helpers'));
  const file = join(cwd, 'helpers/input_boolean.guest.yaml');
  const args = ['check', '--workspace', '--references'];
  await writeFile(file, 'name: Guest');
  assert.partialDeepStrictEqual((await run(args)).json(), {
    checked: 2,
    valid: true,
    issues: [],
    deferred: [
      {
        kind: 'dashboard',
        check: 'reference',
        reason: 'entity_registration',
        target: { kind: 'entity', id: 'input_boolean.guest' }
      }
    ]
  });
  assert.partialDeepStrictEqual((await run(['sync', 'push', '--dry-run'])).json(), [
    { kind: 'helper', operation: 'create' },
    {
      kind: 'dashboard',
      operation: 'noop',
      deferred: [{ path: 'views[0].cards[0].entity', target: { id: 'input_boolean.guest' } }]
    }
  ]);
  await writeFile(file, '[]');
  const blocked = JSON.parse((await run(args)).stdout);
  assert.equal(blocked.issues.length, 1);
  assert.partialDeepStrictEqual(blocked.deferred, [
    { kind: 'dashboard', reason: 'invalid_provider' }
  ]);
  await rm(file);
  assert.partialDeepStrictEqual((await run(args)).json(), {
    valid: false,
    issues: [
      {
        file: 'dashboards/guest-room.yaml',
        path: 'views[0].cards[0].entity',
        target: { kind: 'entity', id: 'input_boolean.guest' }
      }
    ]
  });
  ha.failures['lovelace/dashboards/list'] = { code: 'unauthorized', message: 'denied' };
  const failed = await run(args);
  assert.equal(failed.stdout, '');
  assert.equal(failed.exitCode, 1);
});

test('check accepts items that changed only in HA', async () => {
  const { run } = await drifted();
  assert.partialDeepStrictEqual((await run(['check', '--workspace'])).json(), {
    valid: true,
    checked: 3,
    issues: []
  });
});

test('status, pull and push take several IDs or a kind, without looking at other items', async () => {
  const { run, cwd, edit, store } = await drifted();
  store.addHelper('input_boolean.guest', { name: 'Guest' });
  await run(['sync', 'pull', 'helper', 'input_boolean.guest']);
  const ids = (result: { json: () => unknown }) =>
    (result.json() as { id: string }[]).map(({ id }) => id);
  assert.deepEqual(ids(await run(['sync', 'status', 'script', 'theirs', 'mine', 'mine'])), [
    'mine',
    'theirs'
  ]);
  assert.match(
    (await run(['sync', 'status', 'script', 'mine', 'nope'])).stderr,
    /^not_found.*nope/
  );
  await edit('gone', 'Again');
  await writeFile(join(cwd, 'helpers/input_boolean.guest.yaml'), '[broken');
  await writeFile(join(cwd, 'helpers/notes.txt'), 'not an item');
  const conflict = await run(['sync', 'push', 'script', 'mine', 'gone']);
  assert.match(conflict.stderr, /^conflict: .*"gone" \(modified here, deleted in Home Assistant\)/);
  assert.deepEqual(ids(await run(['sync', 'push', 'script', 'mine', 'theirs', 'mine'])), [
    'mine',
    'theirs'
  ]);
  assert.deepEqual((await run(['sync', 'pull', 'script'])).json(), [
    scriptRow('gone', { operation: 'skip', local: 'modified', remote: 'deleted' }),
    scriptRow('theirs', { operation: 'update', remote: 'modified' })
  ]);
  assert.deepEqual(ids(await run(['sync', 'status', 'script'])), ['gone']);
  const none = await run(['sync', 'pull', 'scene']);
  assert.match(none.stderr, /^not_found: No tracked scene.*\nhint: .*hactl sync pull scene <id>/);
});

test('status without SSH compares other kinds and lists the ones it could not check', async () => {
  const { run, ssh } = await baseSetup();
  const cwd = await syncFolder();
  const status = (...args: string[]) => run(['sync', 'status', ...args], undefined, { cwd });
  await mkdir(join(cwd, 'scripts'));
  await writeFile(join(cwd, 'scripts/new.yaml'), 'alias: New\nsequence: []\n');
  await mkdir(join(cwd, 'packages'));
  await writeFile(join(cwd, 'packages/heating.yaml'), 'input_boolean: {}\n');
  const result = await status();
  assert.equal(result.stderr, '');
  assert.deepEqual(
    (result.json() as { kind: string }[]).toSorted((a, b) => a.kind.localeCompare(b.kind)),
    [
      {
        kind: 'package',
        id: 'heating',
        local: 'added',
        remote: 'unknown',
        reason: 'ssh_not_configured'
      },
      { kind: 'script', id: 'new', local: 'added' }
    ]
  );
  const selected = await status('package');
  assert.match(selected.stderr, /^ssh_not_configured/);
  assert.equal(selected.stdout, '');
  assert.deepEqual(ssh.calls, []);
});

test('unmanaged status discovers stored items without adopting them or touching SSH', async () => {
  const { run, store, ha, cwd, ssh } = await setup();
  store.pushState('automation.runtime', 'on', { id: 'stored' });
  store.pushState('automation.yaml', 'on', { id: 'manual' });
  store.configs.set('automation:stored', automationConfig);
  ha.failures['energy/get_prefs'] = { code: 'not_found', message: 'No prefs' };
  const args = ['sync', 'status', '--unmanaged'];
  const result = await run(args);
  assert.equal(result.stderr, '');
  assert.deepEqual(
    JSON.parse(result.stdout).filter((row: { kind: string }) => row.kind === 'automation'),
    [{ kind: 'automation', id: 'stored', remote: 'added' }]
  );
  assert.deepEqual(await readdir(cwd), []);
  assert.deepEqual(ssh.calls, []);
  await mkdir(join(cwd, 'automations'));
  await writeFile(join(cwd, 'automations/stored.yaml'), 'alias: Different');
  assert.deepEqual((await run([...args, 'automation'])).json(), []);
  assert.equal((await run(['sync', 'pull'])).exitCode, 1);
  ha.failures['config/area_registry/list'] = { code: 'unauthorized', message: 'denied' };
  const denied = await run(args);
  assert.equal(denied.stdout, '');
  assert.notEqual(denied.exitCode, 0);
});

test('unmanaged status needs explicit SSH selection and readable entity records', async () => {
  const { ha, run } = await baseSetup();
  const args = ['sync', 'status', '--unmanaged'];
  assert.match((await run([...args, 'package'])).stderr, /^ssh_not_configured/);
  ha.failures['config/entity_registry/get_entries'] = { code: 'unauthorized', message: 'denied' };
  const result = await run([...args, 'entity']);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
});

test('unmanaged status names what a user set on entities and devices, and --all adds the rest', async () => {
  const { run, store, ha } = await setup();
  const entity = (id: string) => store.entities.find((e) => e['entity_id'] === id)!;
  Object.assign(entity('switch.hidden_plug'), { disabled_by: 'user', hidden_by: 'integration' });
  // A null alias stands for the entity's own name, not for one a user added.
  entity('light.kitchen')['aliases'] = [null];
  entity('automation.hall_light')['aliases'] = [null, 'Hall'];
  const list = async (...args: string[]) =>
    (await run(['sync', 'status', ...args, '--unmanaged'])).json() as { id: string }[];
  const entities = [
    { kind: 'entity', id: 'automation.hall_light', remote: 'added', fields: ['aliases'] },
    { kind: 'entity', id: 'light.kitchen', remote: 'added', fields: ['labels'] },
    { kind: 'entity', id: 'sensor.hall_temp', remote: 'added', fields: ['name', 'area'] },
    { kind: 'entity', id: 'switch.hidden_plug', remote: 'added', fields: ['disabled'] }
  ];
  assert.deepEqual(await list('entity'), entities);
  // Aliases of all entities come in one request.
  assert.equal(ha.sent.filter((m) => String(m['type']).includes('registry/get')).length, 1);
  assert.deepEqual(await list('device'), [
    { kind: 'device', id: 'dev-kitchen', remote: 'added', fields: ['area'] },
    { kind: 'device', id: 'dev-plug', remote: 'added', fields: ['name'] }
  ]);
  const everything = await list('entity', '--all');
  assert.deepEqual(
    everything.filter(({ id }) => !entities.some((row) => row.id === id)),
    ['script.notify_all', 'sensor.unused'].map((id) => ({
      kind: 'entity',
      id,
      remote: 'added',
      fields: []
    }))
  );
  assert.ok((await list('area')).every((row) => !('fields' in row)));
});

test('unmanaged inventory excludes a tracked rename and leaves its lock intact', async () => {
  const { cwd, run } = await renamedLamp();
  const before = await readFile(lockPath(cwd));
  const result = await run(['sync', 'status', 'entity', '--unmanaged', '--all']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /reading_lamp/);
  assert.deepEqual(await readFile(lockPath(cwd)), before);
});

test('unmanaged status rejects invalid scope and missing workspace offline', async () => {
  const { run, cwd, ha } = await setup();
  const args = ['sync', 'status', '--unmanaged'];
  assert.equal((await run([...args, 'entity', 'light.lamp'])).exitCode, 252);
  await writeFile(join(cwd, '.hactl.json'), '{"workspace":"absent"}');
  assert.match((await run(args)).stderr, /^config_error/);
  assert.deepEqual(ha.urls, []);
});
