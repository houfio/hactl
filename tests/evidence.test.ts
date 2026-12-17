import assert from 'node:assert/strict';
import { test } from 'node:test';
import { templateEvidence } from '../src/kinds/template-evidence.ts';
import { evidenceReport, workspaceEvidence } from '../src/operations/evidence.ts';
import { setup, tree } from './helpers.ts';

test('workspace references are local, including incomplete empty results', async () => {
  const { run, ha } = await setup();
  const cwd = await tree({
    'packages/daily.yaml': `template:
  - sensor:
      - state: |
          {{ states('sensor.one') }}
          {{ states(variable) }}
`
  });
  const args = ['related', 'entity', 'sensor.one'];
  assert.equal((await run([...args, '--workspace'])).exitCode, 252);
  const local = await run([...args, '--references', '--workspace'], undefined, {
    cwd,
    env: { HACTL_CONTEXT: 'missing' }
  });
  assert.partialDeepStrictEqual(local.json(), {
    references: [{ file: 'packages/daily.yaml', line: 4, evidence: 'template' }],
    coverage: { source: 'workspace', complete: false, unresolvedTemplates: 1 }
  });
  assert.deepEqual(ha.urls, []);
  assert.partialDeepStrictEqual((await run([...args, '--references'], undefined, { cwd })).json(), {
    references: [],
    coverage: { source: 'deployed' }
  });
  assert.match((await run(['related', '--help'])).stdout, /--workspace/);
});

test('static evidence does not execute, expand or search quoted Jinja code', () => {
  const result = templateEvidence(`states('sensor.prose')
{# {{ states('sensor.comment') }} #}
{% raw %}{{ states('sensor.raw') }}{% endraw %}
{{ "states('sensor.quoted') }}" }}
{% if is_state("binary_sensor.window","on") %}
{{ states('sensor.room')|float + state_attr('climate.room', 'temperature') }}
{{ states.sensor.room.state }}{% endif %}
{{ is_state_attr('light.hall', 'brightness', 0) }}
{{ states('sensor.room' ~ suffix) }}{{ states(var) }}
{{ states(states('sensor.selector')) }}
{% set states = other %}{{ states('sensor.shadowed') }}`);
  assert.deepEqual(
    result.matches.map((m) => m.id),
    [
      'binary_sensor.window',
      'sensor.room',
      'climate.room',
      'sensor.room',
      'light.hall',
      'sensor.selector'
    ]
  );
  assert.equal(result.unresolved.length, 5);
  assert.equal(templateEvidence(`{{ states('sensor.fake') `).matches.length, 0);
});

test('config entry lookup uses a literal entity, imported macro bodies are unknown', () => {
  const result = templateEvidence(`{% from 'tools.jinja' import describe %}
    {{ describe(config_entry_id('sensor.controller')) }}{{ config_entry_id(trigger.entity_id) }}`);
  assert.deepEqual(
    result.matches.map((m) => m.id),
    ['sensor.controller']
  );
  assert.equal(result.unresolved.length, 2);
});

test('mixed expressions report individual dependencies, not routine calculations', () => {
  const result =
    templateEvidence(`{% set n = 1 %}{{ now() }}{{ today_at("10:00") }}{{ (n * 2) | round(2) }}
{{ states('sensor.a') if has_value('sensor.b') else expand('group.g', variable) }}
{{ states['sensor.c'].state }}{{ 'sensor.d' | states }}`);
  assert.deepEqual(
    result.matches.map((m) => m.id),
    ['sensor.a', 'sensor.b', 'group.g', 'sensor.c', 'sensor.d']
  );
  assert.equal(result.unresolved.length, 1);
});

test('workspace lookup distinguishes structured list items, prose and uncertain folded positions', async () => {
  const cwd = await tree({
    'automations/one.yaml': `description: "{{ states('sensor.b') }}"
triggers:
  - entity_id:
      - sensor.a
      - sensor.b
actions:
  - variables:
      result: "{{ states('sensor.a') +
                  states('sensor.b') }}"
`,
    'entities/sensor.b.yaml': 'area: office',
    'energy.yaml': 'device_consumption: [{stat_consumption: "meter:import"}]'
  });
  const docs = await workspaceEvidence(cwd);
  const result = evidenceReport('entity', 'sensor.b', 'workspace', docs);
  assert.deepEqual(
    result.references.map((r) => [r.path, r.line]),
    [
      ['actions[0].variables.result', undefined],
      ['triggers[0].entity_id[1]', 5]
    ]
  );
  assert.equal(
    evidenceReport('area', 'office', 'workspace', docs).references[0]?.file,
    'entities/sensor.b.yaml'
  );
  assert.equal(
    evidenceReport('statistic', 'meter:import', 'workspace', docs).references[0]?.file,
    'energy.yaml'
  );
});

test('workspace documents preserve source positions without resolving tags, aliases or removed files', async () => {
  const cwd = await tree({
    'hactl-lock.json': JSON.stringify({
      version: 1,
      items: { script: { gone: { hash: '0'.repeat(64) }, same: { hash: '1'.repeat(64) } } }
    }),
    'scripts/same.yaml': 'sequence: []',
    'packages/sample.yaml': `automation:
  - trigger:
      entity_id: sensor.source
    action: &ref
      entity_id: !secret opaque
    other: *ref
template: !include ignored.yaml
`,
    'dashboards/new-item.yaml': 'config: {views: [{cards: [{entity: light.first}]}]}'
  });
  const docs = await workspaceEvidence(cwd);
  assert.deepEqual(docs.map((d) => d.id).sort(), ['new-item', 'same', 'sample']);
  const pkg = docs.find((d) => d.kind === 'package')!;
  assert.equal(pkg.document.lines.get('automation[0].trigger.entity_id'), 3);
  assert.deepEqual(
    pkg.refs.map((r) => r.id),
    ['sensor.source']
  );
  assert.deepEqual(
    pkg.document.skipped.map((s) => s.reason),
    ['opaque_tag', 'alias', 'opaque_tag']
  );
  assert.equal(
    docs.find((d) => d.kind === 'dashboard')?.refs[0]?.path,
    'config.views[0].cards[0].entity'
  );
});
