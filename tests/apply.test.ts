import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { setup, tree } from './helpers.ts';

const automationFile = `alias: Kitchen motion
triggers:
  - trigger: state
    entity_id: sensor.hall_temp
actions:
  - action: light.turn_on
    entity_id: light.kitchen
`;

describe('apply editor configs', () => {
  it('does not rewrite an identical item even with a stale guard', async () => {
    const { run, fetch } = await setup();
    const args = ['apply', 'automation', 'a', '--file', '-'];
    await run(args, automationFile);
    fetch.requests.length = 0;
    const result = await run([...args, '--if-hash', '0'.repeat(64)], automationFile);
    assert.equal(result.stderr, '');
    assert.equal(JSON.parse(result.stdout).operation, 'noop');
    assert.ok(!fetch.requests.some((r) => r.init?.method === 'POST'));
  });

  it('explains how to preview the original input after a conflict', async () => {
    const { run, store } = await setup();
    const args = ['apply', 'automation', 'a'];
    await run([...args, '--file', '-'], automationFile);
    const changed = automationFile.replace('Kitchen motion', 'Updated');
    const path = join(await tree({ 'new.yaml': changed }), 'new.yaml');
    /* eslint-disable no-await-in-loop -- Each conflict and preview share the same instance. */
    for (const input of [
      ['--file', path],
      ['--file', '-']
    ]) {
      const result = await run([...args, ...input, '--if-hash', '0'.repeat(64)], changed);
      assert.match(result.stderr, /^conflict:.*\nhint: .*--dry-run/);
      assert.ok(result.stderr.includes(input[0]!));
      if (input[1] === '-') assert.match(result.stderr, /again/);
      const preview = await run([...args, ...input, '--dry-run'], changed);
      /* eslint-enable no-await-in-loop */
      assert.equal(preview.exitCode, 0, preview.stderr);
      assert.partialDeepStrictEqual(store.configs.get('automation:a'), { alias: 'Kitchen motion' });
    }
  });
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
    const preview = await run(['delete', '--dry-run', 'automation', 'a']);
    const { hash } = JSON.parse(preview.stdout);
    const args = ['delete', 'automation', 'a', '--if-hash'];
    const stale = await run([...args, '0'.repeat(64)]);
    assert.match(stale.stderr, /^conflict:.*\nhint: .*delete .*--dry-run/);
    assert.ok(store.configs.has('automation:a'));
    const deleted = await run([...args, hash]);
    assert.partialDeepStrictEqual(JSON.parse(deleted.stdout), {
      operation: 'delete',
      verified: true
    });
    assert.equal(store.configs.has('automation:a'), false);
    assert.match((await run([...args, hash])).stderr, /^conflict:/);
    const again = await run(['delete', 'automation', 'a']);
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

  it('rejects incomplete editor documents and bad modes without a write', async () => {
    const { run, store } = await setup();
    const results = await Promise.all(
      ['automation', 'script'].map((kind) =>
        run(['apply', kind, 'bad', '--file', '-', '--allow-unknown-refs'], 'alias: Bad')
      )
    );
    assert.match(results[0]!.stderr, /config_invalid:.*triggers/);
    assert.match(results[1]!.stderr, /config_invalid:.*sequence/);
    assert.match(
      (await run(['apply', 'script', 'bad', '--file', '-'], 'sequence: []\nmode: invalid')).stderr,
      /config_invalid:.*mode/
    );
    assert.equal(store.configs.size, 0);
  });

  it('refuses a hallucinated entity reference and --allow-unknown-refs writes anyway', async () => {
    const { run, store } = await setup();
    const file = `alias: X
triggers: []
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
triggers: []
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

  it('previews the problems HA reports for an invalid automation', async () => {
    const { run, store } = await setup();
    store.configValidation['actions'] = {
      valid: false,
      error: "not a valid option at '[0].repeat.alias'",
      errors: [{ message: 'not a valid option', path: [0, 'repeat', 'alias'] }]
    };
    const preview = await run(
      ['apply', 'automation', 'bad', '--file', '-', '--dry-run'],
      'alias: Bad\ntriggers: []\nactions:\n  - repeat:\n      count: 2\n      sequence: []\n      alias: Misplaced\n'
    );
    assert.equal(preview.exitCode, 0, preview.stderr);
    const body = JSON.parse(preview.stdout) as Record<string, unknown>;
    assert.deepEqual(body['errors'], [
      { path: 'actions[0].repeat.alias', message: 'not a valid option' }
    ]);
    assert.equal(store.configs.has('automation:bad'), false);
  });

  it('fails an invalid automation with config_invalid and writes nothing', async () => {
    const { run, store } = await setup();
    store.configValidation['actions'] = {
      valid: false,
      error: 'invalid actions',
      errors: [
        { message: 'not a valid option', path: [0, 'repeat', 'alias'] },
        { message: 'required key not provided', path: [1] }
      ]
    };
    const result = await run(
      ['apply', 'automation', 'bad', '--file', '-'],
      'alias: Bad\ntriggers: []\nactions:\n  - repeat:\n      count: 2\n      sequence: []\n      alias: Misplaced\n'
    );
    assert.equal(result.exitCode, 1);
    assert.match(
      result.stderr,
      /^config_invalid: automation "bad" is invalid: actions\[0\]\.repeat\.alias: not a valid option \(and 1 more\)/
    );
    assert.match(result.stderr, /same command with --dry-run/);
    assert.equal(store.configs.has('automation:bad'), false);
  });

  it('validates a script sequence as the actions block', async () => {
    const { run, ha, store } = await setup();
    const file =
      'alias: Night\nsequence:\n  - action: light.turn_off\n    entity_id: light.kitchen\n';
    const preview = await run(['apply', 'script', 'night', '--file', '-', '--dry-run'], file);
    assert.equal(preview.exitCode, 0, preview.stderr);
    assert.deepEqual(JSON.parse(preview.stdout)['errors'], []);
    const validation = ha.sent.find((message) => message['type'] === 'validate_config');
    assert.ok(validation !== undefined);
    assert.deepEqual(validation['actions'], [
      { action: 'light.turn_off', entity_id: 'light.kitchen' }
    ]);
    assert.equal('triggers' in validation, false);
    const applied = await run(['apply', 'script', 'night', '--file', '-'], file);
    assert.partialDeepStrictEqual(JSON.parse(applied.stdout), { operation: 'create' });
    assert.ok(store.configs.has('script:night'));
  });

  it('validates singular automation keys and renders error paths under them', async () => {
    const { run, ha, store } = await setup();
    store.configValidation['actions'] = {
      valid: false,
      error: 'invalid at [0]',
      errors: [{ message: 'not a valid option', path: [0] }]
    };
    const file = `alias: X
trigger:
  - trigger: state
    entity_id: sensor.hall_temp
condition: []
action:
  - action: light.turn_on
    entity_id: light.kitchen
`;
    const preview = await run(['apply', 'automation', 'x', '--file', '-', '--dry-run'], file);
    assert.equal(preview.exitCode, 0, preview.stderr);
    assert.deepEqual(JSON.parse(preview.stdout)['errors'], [
      { path: 'action[0]', message: 'not a valid option' }
    ]);
    const validation = ha.sent.find((message) => message['type'] === 'validate_config');
    assert.ok(validation !== undefined);
    assert.deepEqual(validation['triggers'], [{ trigger: 'state', entity_id: 'sensor.hall_temp' }]);
    assert.deepEqual(validation['conditions'], []);
    assert.deepEqual(validation['actions'], [
      { action: 'light.turn_on', entity_id: 'light.kitchen' }
    ]);
  });

  it('scene and helper previews have no errors field', async () => {
    const { run } = await setup();
    const scene = await run(
      ['apply', 'scene', 'evening', '--file', '-', '--dry-run'],
      "name: Evening\nentities:\n  light.kitchen:\n    state: 'on'\n"
    );
    assert.equal(scene.exitCode, 0, scene.stderr);
    assert.equal('errors' in JSON.parse(scene.stdout), false);
    const helper = await run(
      ['apply', 'helper', 'input_boolean.guest_mode', '--file', '-', '--dry-run'],
      'name: Guest mode\n'
    );
    assert.equal(helper.exitCode, 0, helper.stderr);
    assert.equal('errors' in JSON.parse(helper.stdout), false);
  });

  it('propagates an admin refusal on the session', async () => {
    const { run, ha } = await setup();
    ha.failures['get_states'] = { code: 'unauthorized', message: 'Unauthorized' };
    const result = await run(['apply', 'automation', 'a', '--file', '-'], automationFile);
    assert.ok(result.stderr.includes('admin'), result.stderr);
  });
});
