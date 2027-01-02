import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply, failure, hactl, json, workspace } from './harness.ts';

const toggle = 'input_boolean.resources_toggle';

/** In dependency order. Documents use spellings that Home Assistant rewrites when it stores them. */
const items: readonly [kind: string, id: string, document: Record<string, unknown>][] = [
  ['floor', 'resources_floor', { name: 'Resources floor', level: 2 }],
  ['label', 'resources_label', { name: 'Resources label', color: 'red' }],
  [
    'area',
    'resources_area',
    { name: 'Resources area', floor: 'resources_floor', labels: ['resources_label'] }
  ],
  ['helper', toggle, { name: 'Resources toggle' }],
  [
    'helper',
    'input_number.resources_number',
    { name: 'Resources number', min: 0, max: 10, step: 1 }
  ],
  [
    'helper',
    'schedule.resources_schedule',
    { name: 'Resources schedule', monday: [{ from: '08:00', to: '09:30' }] }
  ],
  [
    'script',
    'resources_script',
    {
      alias: 'Resources script',
      sequence: [{ service: 'input_boolean.turn_on', target: { entity_id: toggle } }]
    }
  ],
  [
    'scene',
    'resources_scene',
    { name: 'Resources scene', entities: { [toggle]: { state: 'on' } } }
  ],
  [
    'automation',
    'resources_automation',
    {
      alias: 'Resources automation',
      trigger: [{ platform: 'state', entity_id: toggle, to: 'on', for: '00:05:00' }],
      condition: [{ condition: 'template', value_template: `{{ is_state('${toggle}', 'on') }}` }],
      action: [
        {
          choose: [
            {
              conditions: [{ condition: 'state', entity_id: toggle, state: 'on' }],
              sequence: [{ service: 'script.resources_script' }]
            }
          ]
        }
      ]
    }
  ],
  [
    'dashboard',
    'resources-dashboard',
    {
      title: 'Resources',
      icon: 'mdi:test-tube',
      config: { views: [{ title: 'Main', cards: [{ type: 'tile', entity: toggle }] }] }
    }
  ],
  ['entity', toggle, { name: 'Renamed', area: 'resources_area', labels: ['resources_label'] }]
];

test('every stored kind survives create, export, sync and delete', async (t) => {
  const { cwd, sync } = await workspace();
  for (const [kind, id, document] of items)
    // eslint-disable-next-line no-await-in-loop -- Later items refer to earlier ones.
    await t.test(`${kind} ${id}`, async () => {
      assert.equal((await apply(kind, id, document))['verified'], true);
      const exported = await hactl(['get', kind, id, '--config']);
      const again = await json(['apply', kind, id, '--file', '-'], { input: exported });
      assert.equal(again['operation'], 'noop', 'the export describes what HA stored');
      await sync('pull', kind, id);
      assert.deepEqual(await sync('status', kind, id), []);
    });
  assert.deepEqual(await sync('push', '--dry-run'), []);
  const check = await json(['check', '--workspace', '--references', '--strict'], { cwd });
  assert.equal(check['checked'], items.length);
  assert.deepEqual(check['issues'], []);
  for (const [kind, id] of items.filter(([name]) => name !== 'entity').toReversed()) {
    // eslint-disable-next-line no-await-in-loop -- Delete consumers first.
    await hactl(['delete', kind, id]);
    // eslint-disable-next-line no-await-in-loop -- Delete consumers first.
    assert.match(await failure(['get', kind, id]), /^not_found/);
  }
});

test('Energy preferences survive an export', async () => {
  await json(['apply', 'energy', '--file', '-'], { input: '{}' });
  const exported = await hactl(['get', 'energy', '--config']);
  const again = await json(['apply', 'energy', '--file', '-'], { input: exported });
  assert.equal(again['operation'], 'noop');
});

test('a device keeps a name and area set by hactl', async () => {
  const [device] = await json<{ id: string }[]>(['get', 'device', '--limit', '1']);
  const original = await json(['get', 'device', device!.id, '--config']);
  await apply('device', device!.id, { ...original, name: 'Resources device', area: 'bedroom' });
  const changed = await json(['get', 'device', device!.id]);
  assert.deepEqual([changed['name'], changed['area']], ['Resources device', 'bedroom']);
  await apply('device', device!.id, original);
});

test('Home Assistant rejects an invalid automation before anything is written', async () => {
  const input = JSON.stringify({ alias: 'Bad', triggers: [{ trigger: 'nope' }], actions: [] });
  const args = ['apply', 'automation', 'resources_bad', '--file', '-'];
  assert.match(await failure(args, { input }), /^config_invalid: .*triggers\[0\]/);
  assert.match(await failure(['get', 'automation', 'resources_bad']), /^not_found/);
});

test('a flow creates a config-entry helper that can be deleted again', async () => {
  const [sensor] = await json<{ id: string }[]>([
    'get',
    'entity',
    '--domain',
    'sensor',
    '--limit',
    '1'
  ]);
  const form = await json<{ id: string }>(['flow', 'start', 'threshold']);
  const created = await json<{ configEntry: string }>(['flow', 'submit', form.id, '--file', '-'], {
    input: JSON.stringify({ name: 'Flow probe', entity_id: sensor!.id, upper: 1, hysteresis: 0 })
  });
  const entry = await json(['get', 'integration', created.configEntry]);
  assert.equal(entry['domain'], 'threshold');
  await hactl(['delete', 'integration', created.configEntry]);
});
