import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { apply, failure, hactl, json, start, workspace } from './harness.ts';

const script = (alias: string) => ({ alias, sequence: [{ delay: 1 }] });

test('one push creates a helper and its consumer, and removing the files deletes both', async () => {
  const { cwd, sync, write } = await workspace();
  await write('helpers/input_boolean.sync_guest.yaml', 'name: Sync guest\n');
  await write(
    'automations/sync_guest.yaml',
    `# Kept by hactl
alias: Sync guest
triggers:
  - trigger: state
    entity_id: input_boolean.sync_guest
actions: []
`
  );
  const pushed = await sync('push');
  assert.deepEqual(
    pushed.map(({ kind, operation }) => [kind, operation]),
    [
      ['helper', 'create'],
      ['automation', 'create']
    ]
  );
  assert.deepEqual(await sync('pull'), []);
  assert.match(await readFile(join(cwd, 'automations/sync_guest.yaml'), 'utf8'), /^# Kept/);

  // Without a lock, equal items are adopted instead of written again.
  await rm(join(cwd, 'hactl-lock.json'));
  assert.ok((await sync('push')).every(({ operation }) => operation === 'lock'));

  await rm(join(cwd, 'helpers'), { recursive: true });
  await rm(join(cwd, 'automations'), { recursive: true });
  const removed = await sync('push');
  assert.deepEqual(
    removed.map(({ kind, operation }) => [kind, operation]),
    [
      ['automation', 'delete'],
      ['helper', 'delete']
    ]
  );
});

test('an edit on each side is a conflict until one side is chosen', async () => {
  const { cwd, sync, write } = await workspace();
  await apply('script', 'sync_conflict', script('Base'));
  await sync('pull', 'script', 'sync_conflict');

  await apply('script', 'sync_conflict', script('Theirs'));
  assert.deepEqual(await sync('push'), [
    { kind: 'script', id: 'sync_conflict', operation: 'skip', remote: 'modified' }
  ]);
  await write('scripts/sync_conflict.yaml', JSON.stringify(script('Mine')));
  assert.match(await failure(['sync', 'push'], { cwd }), /^conflict: .*sync_conflict/);
  assert.equal((await json(['get', 'script', 'sync_conflict', '--config']))['alias'], 'Theirs');

  await sync('push', 'script', 'sync_conflict', '--force');
  assert.equal((await json(['get', 'script', 'sync_conflict', '--config']))['alias'], 'Mine');
  await hactl(['delete', 'script', 'sync_conflict']);
});

test('pull follows an entity renamed in Home Assistant', async () => {
  const { cwd, sync } = await workspace();
  await apply('helper', 'input_boolean.sync_old', { name: 'Sync old' });
  await sync('pull', 'entity', 'input_boolean.sync_old');
  await apply('entity', 'input_boolean.sync_old', { entityId: 'input_boolean.sync_new' });
  const [row] = await sync('pull');
  assert.equal(row?.operation, 'rename');
  assert.equal(row.newId, 'input_boolean.sync_new');
  await readFile(join(cwd, 'entities/input_boolean.sync_new.yaml'));
  assert.deepEqual(await sync('status'), []);
  await hactl(['delete', 'helper', 'input_boolean.sync_old']);
});

test('a killed push keeps its progress and the next one finishes the rest', async () => {
  const { cwd, sync, write } = await workspace();
  const ids = Array.from({ length: 12 }, (_, index) => `sync_bulk_${index + 10}`);
  await Promise.all(
    ids.map((id) => write(`areas/${id}.yaml`, `name: ${id.replaceAll('_', ' ')}\n`))
  );
  const push = start(['sync', 'push'], { cwd });
  const closed = once(push, 'close');
  const lock = join(cwd, 'hactl-lock.json');
  // eslint-disable-next-line no-await-in-loop -- Wait for the first checkpoints.
  while (!(await readFile(lock, 'utf8').catch(() => '')).includes(ids[1]!)) {
    assert.equal(push.exitCode, null, 'push ended before it could be killed');
    // eslint-disable-next-line no-await-in-loop -- Wait for the first checkpoints.
    await delay(2);
  }
  push.kill('SIGKILL');
  await closed;

  assert.match(await failure(['sync', 'push'], { cwd }), /^conflict: workspace busy/);
  await rm(join(cwd, '.hactl-sync.guard'));
  const rest = await sync('push');
  assert.ok(rest.length > 0 && rest.length < ids.length, `${rest.length} items were left`);
  assert.deepEqual(await sync('status'), []);
  await rm(join(cwd, 'areas'), { recursive: true });
  await sync('push');
});
