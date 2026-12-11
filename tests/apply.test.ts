import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setup } from './helpers.ts';

const automationFile = `alias: Kitchen motion
triggers:
  - trigger: state
    entity_id: sensor.hall_temp
actions:
  - action: light.turn_on
    entity_id: light.kitchen
`;

describe('apply editor configs', () => {
  it('creates an automation, then reports noop for the same file', async () => {
    const { run, store } = await setup();
    const created = await run(
      ['apply', 'automation', 'kitchen_motion', '--file', '-'],
      automationFile
    );
    assert.partialDeepStrictEqual(JSON.parse(created.stdout), {
      operation: 'create',
      kind: 'automation',
      id: 'kitchen_motion',
      verified: true
    });
    assert.partialDeepStrictEqual(store.configs.get('automation:kitchen_motion'), {
      id: 'kitchen_motion',
      alias: 'Kitchen motion'
    });
    const again = await run(
      ['apply', 'automation', 'kitchen_motion', '--file', '-'],
      automationFile
    );
    assert.partialDeepStrictEqual(JSON.parse(again.stdout), { operation: 'noop', verified: true });
  });

  it('normalizes singular keys the way HA stores them', async () => {
    const { run, store } = await setup();
    const file = `alias: X
trigger:
  - trigger: state
    entity_id: sensor.hall_temp
action:
  - service: light.turn_on
    entity_id: light.kitchen
`;
    await run(['apply', 'automation', 'x', '--file', '-'], file);
    assert.partialDeepStrictEqual(store.configs.get('automation:x'), {
      triggers: [{ trigger: 'state' }],
      actions: [{ action: 'light.turn_on' }]
    });
    const again = await run(['apply', 'automation', 'x', '--file', '-'], file);
    assert.partialDeepStrictEqual(JSON.parse(again.stdout), { operation: 'noop' });
  });

  it('updates an automation and the printed hash changes', async () => {
    const { run } = await setup();
    await run(['apply', 'automation', 'a', '--file', '-'], automationFile);
    const updated = await run(
      ['apply', 'automation', 'a', '--file', '-'],
      automationFile.replace('Kitchen motion', 'Renamed')
    );
    const body = JSON.parse(updated.stdout);
    assert.partialDeepStrictEqual(body, { operation: 'update', verified: true });
    assert.ok(body.hash);
  });

  it('deletes a config and a second delete fails not_found', async () => {
    const { run, store } = await setup();
    await run(['apply', 'automation', 'a', '--file', '-'], automationFile);
    const deleted = await run(['apply', 'automation', 'a', '--delete']);
    assert.partialDeepStrictEqual(JSON.parse(deleted.stdout), {
      operation: 'delete',
      verified: true
    });
    assert.equal(store.configs.has('automation:a'), false);
    const again = await run(['apply', 'automation', 'a', '--delete']);
    assert.ok(again.stderr.includes('not_found'), again.stderr);
    assert.ok(again.stderr.includes('automation "a" does not exist'), again.stderr);
  });

  it('previews an update with --dry-run without writing', async () => {
    const { run, store } = await setup();
    await run(['apply', 'automation', 'a', '--file', '-'], automationFile);
    const preview = await run(
      ['apply', 'automation', 'a', '--dry-run', '--file', '-'],
      automationFile.replace('Kitchen motion', 'Renamed')
    );
    const body = JSON.parse(preview.stdout);
    assert.partialDeepStrictEqual(body, { operation: 'update', kind: 'automation', id: 'a' });
    assert.ok(body.diff);
    assert.partialDeepStrictEqual(store.configs.get('automation:a'), { alias: 'Kitchen motion' });
  });

  it('fails the write when --if-hash does not match the live hash', async () => {
    const { run, store } = await setup();
    await run(['apply', 'automation', 'a', '--file', '-'], automationFile);
    const result = await run(
      ['apply', 'automation', 'a', '--file', '-', '--if-hash', '0'.repeat(64)],
      automationFile.replace('Kitchen motion', 'Renamed')
    );
    assert.ok(result.stderr.includes('conflict'), result.stderr);
    assert.ok(result.stderr.includes('changed since the --if-hash hash was read'), result.stderr);
    assert.partialDeepStrictEqual(store.configs.get('automation:a'), { alias: 'Kitchen motion' });
  });

  it('refuses a file containing !secret before connecting', async () => {
    const { run, ha } = await setup();
    const result = await run(['apply', 'automation', 'a', '--file', '-'], 'x: !secret token\n');
    assert.ok(result.stderr.includes('error'), result.stderr);
    assert.deepEqual(ha.urls, []);
  });

  it('fails with both --file and --delete', async () => {
    const { run } = await setup();
    const result = await run(
      ['apply', 'automation', 'a', '--file', '-', '--delete'],
      automationFile
    );
    assert.ok(result.stderr.includes('usage_error'), result.stderr);
  });

  it('refuses a hallucinated entity reference and --allow-unknown-refs writes anyway', async () => {
    const { run, store } = await setup();
    const file = `alias: X
actions:
  - action: light.turn_on
    entity_id: light.not_real
`;
    const refused = await run(['apply', 'automation', 'a', '--file', '-'], file);
    assert.ok(
      refused.stderr.includes(
        'entity "light.not_real" referenced at actions[0].entity_id does not exist'
      ),
      refused.stderr
    );
    assert.equal(store.configs.has('automation:a'), false);
    const written = await run(
      ['apply', 'automation', 'a', '--file', '-', '--allow-unknown-refs'],
      file
    );
    assert.partialDeepStrictEqual(JSON.parse(written.stdout), { operation: 'create' });
  });

  it('skips references inside templates', async () => {
    const { run } = await setup();
    const file = `alias: X
actions:
  - action: light.turn_on
    entity_id: "{{ states('sensor.made_up') }}"
`;
    const result = await run(['apply', 'automation', 'a', '--file', '-'], file);
    assert.partialDeepStrictEqual(JSON.parse(result.stdout), { operation: 'create' });
  });

  it('fails with conflict when a YAML-defined automation uses the id', async () => {
    const { run, store } = await setup();
    store.pushState('automation.hall_motion', 'on', { id: 'hall_motion' });
    const result = await run(['apply', 'automation', 'hall_motion', '--file', '-'], automationFile);
    assert.ok(result.stderr.includes('conflict'), result.stderr);
    assert.ok(result.stderr.includes('automation.hall_motion'), result.stderr);
    assert.equal(store.configs.has('automation:hall_motion'), false);
  });

  it('creates and updates a script and a scene', async () => {
    const { run, store } = await setup();
    const script = `alias: Night
sequence:
  - action: light.turn_off
    entity_id: light.kitchen
`;
    const scene = `name: Evening
entities:
  light.kitchen:
    state: 'on'
`;
    const s = await run(['apply', 'script', 'night', '--file', '-'], script);
    assert.partialDeepStrictEqual(JSON.parse(s.stdout), { operation: 'create', kind: 'script' });
    assert.partialDeepStrictEqual(store.configs.get('script:night'), {
      sequence: [{ action: 'light.turn_off' }]
    });
    const c = await run(['apply', 'scene', 'evening', '--file', '-'], scene);
    assert.partialDeepStrictEqual(JSON.parse(c.stdout), { operation: 'create', kind: 'scene' });
    assert.partialDeepStrictEqual(store.configs.get('scene:evening'), { id: 'evening' });
  });

  it('propagates an admin refusal on the session', async () => {
    const { run, ha } = await setup();
    ha.failures['get_states'] = { code: 'unauthorized', message: 'Unauthorized' };
    const result = await run(['apply', 'automation', 'a', '--file', '-'], automationFile);
    assert.ok(result.stderr.includes('admin'), result.stderr);
  });
});
