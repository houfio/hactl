import assert from 'node:assert/strict';
import { once } from 'node:events';
import { text } from 'node:stream/consumers';
import { after, before, test } from 'node:test';
import { apply, eventually, failure, hactl, json, start } from './harness.ts';

const source = 'input_boolean.activity_source';
const target = 'input_boolean.activity_target';

before(async () => {
  await apply('helper', source, { name: 'Activity source' });
  await apply('helper', target, { name: 'Activity target' });
  await apply('automation', 'activity_copy', {
    alias: 'Activity copy',
    triggers: [{ trigger: 'state', entity_id: source, to: 'on' }],
    actions: [{ action: 'input_boolean.turn_on', target: { entity_id: target } }]
  });
});

after(async () => {
  await hactl(['delete', 'automation', 'activity_copy']);
  await hactl(['delete', 'helper', source]);
  await hactl(['delete', 'helper', target]);
});

test('a call can be followed through its trace to the change it caused', async () => {
  const watching = json(['watch', '--entity', target, '--until', 'on', '--timeout', '20s']);
  const changed = await json<{ id: string; state: string }[]>([
    'call',
    'input_boolean.turn_on',
    '--entity',
    source
  ]);
  assert.ok(changed.some(({ id, state }) => id === source && state === 'on'));
  assert.equal((await watching)['state'], 'on');

  const run = await json<{ context: string }>(['traces', 'automation.activity_copy', 'last']);
  // HA records changes in the background, shortly after they happen.
  await eventually(async () => {
    const recorded = ['logbook', '--event-context', run.context, '--since', '1h'];
    const entries = await json<{ entity?: string }[]>(recorded);
    assert.ok(entries.some(({ entity }) => entity === target));
    assert.match(await hactl(['history', target, '--since', '1h']), /"on"/);
  });
  assert.equal(await hactl(['template', `{{ states('${target}') }}`]), 'on\n');
});

test('references and search find the automation that uses an entity', async () => {
  const { references } = await json<{ references: { id: string }[] }>([
    'related',
    'entity',
    source,
    '--references'
  ]);
  assert.deepEqual(
    references.map(({ id }) => id),
    ['activity_copy']
  );
  assert.match(await hactl(['search', 'activity copy']), /activity_copy/);
});

test('a read-only profile and a wrong token are refused', async () => {
  const guarded = { env: { HACTL_CONTEXT: 'guarded' } };
  await json(['overview'], guarded);
  const call = ['call', 'input_boolean.turn_off', '--entity', target];
  assert.match(await failure(call, guarded), /^read_only/);
  assert.equal(await hactl(['template', `{{ states('${target}') }}`]), 'on\n');
  assert.match(await failure(['overview'], { env: { HACTL_TOKEN: 'wrong' } }), /^unauthorized/);
});

test('following a log ends cleanly on Ctrl+C', async () => {
  const child = start(['logs', '--follow']);
  const closed = once(child, 'close');
  const errors = text(child.stderr);
  await once(child.stdout, 'data');
  child.stdout.resume();
  child.kill('SIGINT');
  assert.deepEqual(await closed, [0, null]);
  assert.equal(await errors, '');
});

test('a reader that closes the pipe early does not crash the program', async () => {
  const child = start(['--help']);
  child.stdout.destroy();
  const errors = text(child.stderr);
  assert.deepEqual(await once(child, 'close'), [0, null]);
  assert.equal(await errors, '');
});
