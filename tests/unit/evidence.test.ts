import assert from 'node:assert/strict';
import { test } from 'node:test';
import { syncKind } from '../../src/kinds/index.ts';
import { templateEvidence } from '../../src/kinds/template-evidence.ts';
import {
  desiredEvidence,
  evidenceIndex,
  evidenceReport,
  workspaceEvidence
} from '../../src/operations/evidence.ts';
import { setup, tree } from './helpers.ts';

test('ambiguous script owners share one readable document without claiming a runtime entity', async () => {
  const { store, run, fetch } = await setup();
  store.configs.set('script:notify', { sequence: [{ target: { entity_id: 'light.gone' } }] });
  for (const entity_id of ['script.one', 'script.two']) {
    store.entities.push({ entity_id, platform: 'script', unique_id: 'notify' });
    store.pushState(entity_id, 'off');
  }
  const result = await run(['related', 'entity', 'light.gone', '--references']);
  assert.partialDeepStrictEqual(result.json(), {
    references: [{ kind: 'script', id: 'notify', path: 'sequence[0].target.entity_id' }]
  });
  assert.equal(fetch.requests.filter((req) => req.url.endsWith('/script/config/notify')).length, 1);
  assert.equal('entity' in JSON.parse((await run(['get', 'script', 'notify'])).stdout), false);
});

test('chart alternatives share locations without treating ordinary cards as statistics', async () => {
  const { store, run, ha } = await setup();
  const ids = ['sensor.a', 'sensor.b', 'sensor.c', 'sensor.d', 'sensor.retired'];
  const body = {
    views: [
      {
        cards: [
          { type: 'statistic', entity: ids[0] },
          {
            type: 'statistics-graph',
            entities: [ids[1], ids[1], ids[2], { entity: ids[3] }, { entity: ids[4] }, 'meter:gas']
          },
          { type: 'entity', entity: 'sensor.plain' }
        ]
      }
    ]
  };
  store.dashboards.set('meter-view', {
    itemId: 'main',
    url_path: 'meter-view',
    title: 'Meter',
    mode: 'storage',
    icon: null,
    require_admin: false,
    show_in_sidebar: true,
    body
  });
  const cwd = await tree({ 'dashboards/meter-view.yaml': JSON.stringify({ config: body }) });
  const local = evidenceIndex('workspace', await workspaceEvidence(cwd));
  assert.equal(ha.sent.length, 0);
  await Promise.all(
    ids.map(async (id) => {
      const matches = local.references('statistic', id);
      assert.equal(matches.length, id === 'sensor.b' ? 2 : 1);
      assert.deepEqual(matches, local.references('entity', id));
      await Promise.all(
        ['entity', 'statistic'].map(async (kind) => {
          const live = JSON.parse((await run(['related', kind, id, '--references'])).stdout);
          assert.deepEqual(
            live.references.map((r: { path: string }) => r.path),
            matches.map((r) => r.path.slice('config.'.length))
          );
        })
      );
    })
  );
  assert.ok(!ha.sent.some((x) => String(x['type']).startsWith('recorder/')));
  assert.equal(local.references('statistic', 'sensor.plain').length, 0);
  assert.equal(local.references('entity', 'meter:gas').length, 0);
  assert.equal(local.references('statistic', 'meter:gas').length, 1);
});

test('assignment metadata is not a template source in local or projected documents', async () => {
  const name = "{{ states('sensor.prose') }} {{ states(variable) }}";
  const area = { name, labels: ['work'] };
  const energy = { device_consumption: [{ name, stat_consumption: 'meter:gas' }] };
  const cwd = await tree({
    'areas/study.yaml': JSON.stringify(area),
    'energy.yaml': JSON.stringify(energy)
  });
  const projected = [
    desiredEvidence(syncKind('area'), 'study', area, 'areas/study.yaml'),
    desiredEvidence(syncKind('energy'), 'preferences', energy, 'energy.yaml')
  ].filter((x) => x !== undefined);
  for (const index of [
    evidenceIndex('workspace', await workspaceEvidence(cwd)),
    evidenceIndex('projected', projected)
  ]) {
    assert.equal(index.coverage.unresolvedTemplates, 0);
    assert.deepEqual(index.references('entity', 'sensor.prose'), []);
    assert.equal(index.references('label', 'work')[0]?.path, 'labels[0]');
    assert.equal(index.references('statistic', 'meter:gas').length, 1);
  }
});

test('deployed assignments and Energy references match exported paths without reading editor details for registry rows', async () => {
  const { ha, run } = await setup();
  ha.results['config/area_registry/list'] = [
    { area_id: 'study', name: 'Study', floor_id: 'upstairs', labels: ['work'] }
  ];
  ha.results['config/device_registry/list'] = [{ id: 'plug', area_id: 'study' }];
  ha.results['config/entity_registry/list'] = [{ entity_id: 'sensor.price', labels: ['work'] }];
  ha.results['energy/get_prefs'] = {
    energy_sources: [
      { type: 'gas', stat_energy_from: 'external:gas', entity_energy_price: 'sensor.price' }
    ]
  };
  const lookup = async (kind: string, id: string) =>
    JSON.parse((await run(['related', kind, id, '--references'])).stdout).references;
  assert.deepEqual(
    await lookup('label', 'work'),
    ['area', 'entity'].map((kind, i) => ({
      kind,
      id: i ? 'sensor.price' : 'study',
      path: 'labels[0]',
      evidence: 'literal'
    }))
  );
  assert.deepEqual(await lookup('area', 'study'), [
    { kind: 'device', id: 'plug', path: 'area', evidence: 'literal' }
  ]);
  assert.deepEqual(await lookup('floor', 'upstairs'), [
    { kind: 'area', id: 'study', path: 'floor', evidence: 'literal' }
  ]);
  assert.deepEqual(await lookup('statistic', 'external:gas'), [
    {
      kind: 'energy',
      id: 'preferences',
      path: 'energy_sources[0].stat_energy_from',
      evidence: 'literal'
    }
  ]);
  assert.deepEqual(await lookup('entity', 'sensor.price'), [
    {
      kind: 'energy',
      id: 'preferences',
      path: 'energy_sources[0].entity_energy_price',
      evidence: 'literal'
    }
  ]);
  assert.ok(!ha.sent.some((m) => m['type'] === 'config/entity_registry/get'));
});

test('Energy coverage distinguishes absent preferences, unsupported HA, and failed reads', async () => {
  const { ha, run } = await setup();
  const args = ['related', 'statistic', 'external:gas', '--references'];
  const cmd = 'energy/get_prefs';
  ha.failures[cmd] = { code: 'not_found', message: 'No prefs' };
  const absent = JSON.parse((await run(args)).stdout);
  assert.ok(!absent.coverage.skipped.some((s: { kind: string }) => s.kind === 'energy'));
  ha.failures[cmd] = { code: 'unknown_command', message: 'unavailable' };
  assert.partialDeepStrictEqual((await run(args)).json(), {
    coverage: { complete: false, skipped: [{ kind: 'energy', reason: 'unsupported_integration' }] }
  });
  ha.failures[cmd] = { code: 'unauthorized', message: 'denied' };
  assert.equal((await run(args)).stdout, '');
  delete ha.failures[cmd];
  ha.results[cmd] = { energy_sources: 'bad' };
  const failure = await run(args);
  assert.equal(failure.stdout, '');
  assert.match(failure.stderr, /ha_error/);
});

test('workspace references are local, including incomplete empty results', async () => {
  const { run, ha, fetch, ssh } = await setup();
  const cwd = await tree({
    'energy.yaml': 'device_consumption:\n  - stat_consumption: meter:gas\n',
    'packages/daily.yaml': `template:
  - sensor:
      - state: |
          {{ states('sensor.one') }}
          {{ states(variable) }}
`
  });
  const args = ['related', 'entity', 'sensor.one'];
  const options = {
    cwd,
    env: { HACTL_CONTEXT: 'missing' }
  };
  const local = await run([...args, '--workspace'], undefined, options);
  assert.partialDeepStrictEqual(
    (await run(['related', 'statistic', 'meter:gas', '--workspace'], undefined, options)).json(),
    { references: [{ file: 'energy.yaml' }] }
  );
  assert.deepEqual(fetch.requests, []);
  assert.deepEqual(ssh.calls, []);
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
