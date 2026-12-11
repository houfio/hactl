import assert from 'node:assert/strict';
import { test } from 'node:test';
import { haFixtures, setup as baseSetup } from './helpers.ts';

const fixtures = await haFixtures();
const entries = [
  { entry_id: 'e-hue', domain: 'hue', title: 'Hue bridge', state: 'loaded' },
  {
    entry_id: 'e-mqtt',
    domain: 'mqtt',
    title: 'Broker',
    state: 'setup_error',
    reason: 'cannot connect'
  },
  { entry_id: 'e-off', domain: 'zha', title: 'Zigbee', state: 'setup_error', disabled_by: 'user' }
];
const issues = {
  issues: [
    { domain: 'hue', issue_id: 'bulb_gone', severity: 'warning' },
    { domain: 'mqtt', issue_id: 'broker', severity: 'error' },
    { domain: 'ha', issue_id: 'old', severity: 'critical', ignored: true }
  ]
};
interface Hit {
  readonly type: string;
  readonly id: string;
  readonly name?: string;
  readonly state?: string;
  readonly area?: string;
  readonly score: number;
}

async function discoverySetup() {
  const env = await baseSetup();
  env.ha.results = {
    ...fixtures,
    get_config: { version: '2026.12.0', state: 'RUNNING' },
    'search/related': {}
  };
  return {
    ...env,
    overview: (...args: string[]) => env.run(['overview', ...args]),
    search: (...args: string[]) => env.run(['search', ...args]),
    related: (...args: string[]) => env.run(['related', ...args])
  };
}

/** discoverySetup plus overview's unhealthy integration and repair issues. */
async function overviewSetup() {
  const env = await discoverySetup();
  env.ha.results['config_entries/get'] = entries;
  env.ha.results['repairs/list_issues'] = issues;
  return env;
}

test('overview summarizes a healthy instance without any SSH call', async () => {
  const { overview, ssh } = await overviewSetup();
  const result = await overview();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    version: '2026.12.0',
    state: 'RUNNING',
    counts: { entities: 7, devices: 2, areas: 3, floors: 2, labels: 2, services: 3 },
    domains: [
      { domain: 'automation', total: 2 },
      { domain: 'light', total: 1 },
      { domain: 'script', total: 1 },
      { domain: 'sensor', total: 2 },
      { domain: 'switch', total: 1 }
    ],
    unhealthyIntegrations: [
      {
        id: 'e-mqtt',
        domain: 'mqtt',
        title: 'Broker',
        state: 'setup_error',
        reason: 'cannot connect'
      }
    ],
    repairs: { total: 2, bySeverity: { error: 1, warning: 1 } }
  });
  assert.deepEqual(ssh.calls, []);
});

test('overview counts unavailable and unknown states per domain', async () => {
  const { overview, ha } = await overviewSetup();
  ha.results['get_states'] = [
    { entity_id: 'light.hall', state: 'on', attributes: {}, last_changed: '2026' },
    { entity_id: 'light.attic', state: 'unavailable', attributes: {}, last_changed: '2026' },
    { entity_id: 'light.basement', state: 'unknown', attributes: {}, last_changed: '2026' }
  ];
  assert.deepEqual((await overview()).json(), {
    version: '2026.12.0',
    state: 'RUNNING',
    counts: { entities: 3, devices: 2, areas: 3, floors: 2, labels: 2, services: 3 },
    domains: [{ domain: 'light', total: 3, unavailable: 1, unknown: 1 }],
    unhealthyIntegrations: [
      {
        id: 'e-mqtt',
        domain: 'mqtt',
        title: 'Broker',
        state: 'setup_error',
        reason: 'cannot connect'
      }
    ],
    repairs: { total: 2, bySeverity: { error: 1, warning: 1 } }
  });
});

test('overview omits refused sections and names them in unavailable', async () => {
  const { overview, ha } = await overviewSetup();
  ha.failures['config_entries/get'] = { code: 'unauthorized', message: 'denied' };
  ha.failures['repairs/list_issues'] = { code: 'unknown_command', message: 'Unknown command.' };
  const result = (await overview()).json() as Record<string, unknown>;
  assert.equal('unhealthyIntegrations' in result, false);
  assert.equal('repairs' in result, false);
  assert.deepEqual(result['unavailable'], ['integrations', 'repairs']);
});

test('overview prints repairs total 0 without bySeverity', async () => {
  const { overview, ha } = await overviewSetup();
  ha.results['repairs/list_issues'] = { issues: [{ domain: 'ha', issue_id: 'x', ignored: true }] };
  assert.deepEqual((await overview()).json(), {
    version: '2026.12.0',
    state: 'RUNNING',
    counts: { entities: 7, devices: 2, areas: 3, floors: 2, labels: 2, services: 3 },
    domains: [
      { domain: 'automation', total: 2 },
      { domain: 'light', total: 1 },
      { domain: 'script', total: 1 },
      { domain: 'sensor', total: 2 },
      { domain: 'switch', total: 1 }
    ],
    unhealthyIntegrations: [
      {
        id: 'e-mqtt',
        domain: 'mqtt',
        title: 'Broker',
        state: 'setup_error',
        reason: 'cannot connect'
      }
    ],
    repairs: { total: 0 }
  });
});

test('a multi-token search finds an entity by name and area', async () => {
  const { search } = await discoverySetup();
  const hits = (await search('kitchen ceiling')).json() as Hit[];
  const entity = hits.find((hit) => hit.type === 'entity');
  assert.ok(entity);
  assert.equal(entity.id, 'light.kitchen');
  assert.equal(entity.state, 'on');
  assert.equal(entity.area, 'kitchen');
});

test('exact ids, id prefixes and exact names rank above word matches', async () => {
  const { search } = await discoverySetup();
  const exact = (await search('kitchen')).json() as Hit[];
  assert.deepEqual(
    exact[0],
    { type: 'area', id: 'kitchen', name: 'Kitchen', score: 4 },
    'the area id is the query'
  );
  const prefix = (await search('light')).json() as Hit[];
  assert.equal(prefix[0]?.id, 'light.kitchen');
  assert.equal(prefix[0]?.score, 3);
  const byName = (await search('hall temperature')).json() as Hit[];
  assert.equal(byName[0]?.id, 'sensor.hall_temp');
  assert.equal(byName[0]?.score, 2);
});

test('--type narrows the kinds and --limit caps the output', async () => {
  const { search } = await discoverySetup();
  const hits = (await search('kitchen', '--type', 'entity')).json() as Hit[];
  assert.ok(hits.every((hit) => hit.type === 'entity'));
  assert.deepEqual(
    hits.map((hit) => hit.id),
    ['light.kitchen']
  );
  const capped = (await search('turn', '--type', 'service', '--limit', '1')).json() as Hit[];
  assert.equal(capped.length, 1);
  const types = (await search('turn_on --type service')).json() as Hit[];
  assert.ok(types.every((hit) => hit.type === 'service'));
});

test('--type integration matches config entries by entry id, title and domain', async () => {
  const { search } = await discoverySetup();
  const byDomain = (await search('mqtt', '--type', 'integration')).json() as Hit[];
  assert.deepEqual(byDomain, [{ type: 'integration', id: 'c2', name: 'MQTT', score: 2 }]);
  const byTitle = (await search('zigbee', '--type', 'integration')).json() as Hit[];
  assert.deepEqual(byTitle, [{ type: 'integration', id: 'c3', name: 'Zigbee', score: 2 }]);
  const byId = (await search('c1', '--type', 'integration')).json() as Hit[];
  assert.deepEqual(byId, [{ type: 'integration', id: 'c1', name: 'Philips hue', score: 4 }]);
  const defaults = (await search('mqtt')).json() as Hit[];
  assert.ok(defaults.some((hit) => hit.type === 'integration' && hit.id === 'c2'));
});

test('repeated --type unions kinds', async () => {
  const { search } = await discoverySetup();
  const hits = (await search('energy', '--type', 'label', '--type', 'device')).json() as Hit[];
  assert.deepEqual(hits, [{ type: 'label', id: 'energy', name: 'Energy', score: 4 }]);
});

test('registry-only entities and disabled devices stay out', async () => {
  const { search } = await discoverySetup();
  assert.deepEqual((await search('unused')).json(), []);
  assert.deepEqual((await search('strength')).json(), []);
});

test('invalid queries and flags are usage_error without connecting', async () => {
  const { search, ha } = await discoverySetup();
  await Promise.all(
    [
      ['   '],
      ['light', '--type', 'bogus'],
      ['light', '--limit', '0'],
      ['light', '--limit', 'many']
    ].map(async (args) => {
      const result = await search(...args);
      assert.equal(result.stdout, '', args.join(' '));
      assert.match(result.stderr, /^usage_error/, args.join(' '));
    })
  );
  assert.deepEqual(ha.urls, []);
});

test('related entity prints the related ids grouped and sorted by kind', async () => {
  const { related, ha } = await discoverySetup();
  ha.results['search/related'] = {
    device: ['dev-kitchen'],
    area: ['kitchen'],
    automation: ['automation.evening', 'automation.dawn'],
    config_entry: []
  };
  assert.deepEqual((await related('entity', 'light.kitchen')).json(), {
    area: ['kitchen'],
    automation: ['automation.dawn', 'automation.evening'],
    device: ['dev-kitchen']
  });
  const sent = ha.sent
    .filter((message) => message['type'] === 'search/related')
    .map(({ id: _id, ...rest }) => rest);
  assert.deepEqual(sent, [
    { type: 'search/related', item_type: 'entity', item_id: 'light.kitchen' }
  ]);
});

test('related integration lists the resources of a config entry', async () => {
  const { related, ha } = await discoverySetup();
  ha.results['search/related'] = {
    entity: ['sensor.outdoor_temperature'],
    config_entry: ['c1', 'e-2'],
    integration: ['hue'],
    automation: ['automation.a']
  };
  const result = await related('integration', 'c1');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    automation: ['automation.a'],
    domain: ['hue'],
    entity: ['sensor.outdoor_temperature'],
    integration: ['c1', 'e-2']
  });
  const sent = ha.sent
    .filter((message) => message['type'] === 'search/related')
    .map(({ id: _id, ...rest }) => rest);
  assert.deepEqual(sent, [{ type: 'search/related', item_type: 'config_entry', item_id: 'c1' }]);
});

test('related integration fails not_found for an unknown entry before searching', async () => {
  const { related, ha } = await discoverySetup();
  const result = await related('integration', 'e-none');
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, 'not_found: integration "e-none" does not exist\n');
  assert.equal(ha.sent.filter((message) => message['type'] === 'search/related').length, 0);
});

test('related validates devices, areas, floors and labels in their registries', async () => {
  const { related, ha } = await discoverySetup();
  ha.results['search/related'] = { entity: ['light.kitchen'] };
  await Promise.all(
    (
      [
        ['device', 'dev-kitchen'],
        ['area', 'kitchen'],
        ['floor', 'attic'],
        ['label', 'night']
      ] as [string, string][]
    ).map(async ([kind, id]) => {
      const result = await related(kind, id);
      assert.equal(result.exitCode, 0, `${kind} ${id}: ${result.stderr}`);
      assert.deepEqual(result.json(), { entity: ['light.kitchen'] });
    })
  );
});

test('related automation checks the entity exists in states or the registry', async () => {
  const { related, ha } = await discoverySetup();
  ha.results['get_states'] = [
    { entity_id: 'automation.evening', state: 'on', attributes: {}, last_changed: '2026' }
  ];
  ha.results['search/related'] = { entity: ['light.kitchen', 'switch.hidden_plug'] };
  assert.deepEqual((await related('automation', 'automation.evening')).json(), {
    entity: ['light.kitchen', 'switch.hidden_plug']
  });
});

test('an id that does not exist is not_found', async () => {
  const { related } = await discoverySetup();
  await Promise.all(
    (
      [
        ['entity', 'light.nope'],
        ['device', 'dev-nope'],
        ['area', 'nope'],
        ['floor', 'nope'],
        ['label', 'nope']
      ] as [string, string][]
    ).map(async ([kind, id]) => {
      const result = await related(kind, id);
      assert.equal(result.stdout, '', `${kind} ${id}`);
      assert.equal(result.stderr, `not_found: ${kind} "${id}" does not exist\n`, `${kind} ${id}`);
    })
  );
});

test('an unsupported kind or a wrong domain is a usage_error without connecting', async () => {
  const { related, ha } = await discoverySetup();
  await Promise.all(
    [
      ['widget', 'foo'],
      ['automation', 'light.kitchen'],
      ['script', 'automation.x']
    ].map(async (args) => {
      const result = await related(...args);
      assert.equal(result.stdout, '', args.join(' '));
      assert.match(result.stderr, /^usage_error/, args.join(' '));
    })
  );
  assert.deepEqual(ha.urls, []);
});

test('no relations prints an empty object', async () => {
  const { related } = await discoverySetup();
  assert.deepEqual((await related('entity', 'sensor.yaml_only')).json(), {});
});
