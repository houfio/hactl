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
  readonly kind: string;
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
    counts: {
      entities: 7,
      devices: 2,
      areas: 3,
      floors: 2,
      labels: 2,
      services: 3,
      pendingUpdates: 0
    },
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
    counts: {
      entities: 3,
      devices: 2,
      areas: 3,
      floors: 2,
      labels: 2,
      services: 3,
      pendingUpdates: 0
    },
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

test('overview counts only active update entities', async () => {
  const { ha, overview } = await overviewSetup();
  ha.results['get_states'] = ['on', 'off', 'unavailable'].map((state, i) => ({
    entity_id: `update.item_${i}`,
    attributes: {},
    state,
    last_changed: '2026'
  }));
  assert.equal(JSON.parse((await overview()).stdout).counts.pendingUpdates, 1);
  assert.equal(ha.sent.filter((m) => m['type'] === 'get_states').length, 1);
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

test('ranked and native searches share fields across every searchable collection', async () => {
  const { run, store, ha } = await baseSetup();
  const kitchen = store.areas.find((a) => a['area_id'] === 'kitchen');
  assert.ok(kitchen);
  kitchen['name'] = 'Galley';
  kitchen['aliases'] = ['Cookhouse'];
  await Promise.all(
    (
      [
        ['entity', 'galLEY   hue CEILING', 'light.kitchen'],
        ['device', 'galley ceiling', 'dev-kitchen'],
        ['area', 'cookhouse galley', 'kitchen'],
        ['floor', 'loft attic', 'attic'],
        ['label', 'used night', 'night'],
        ['service', 'light turn_on', 'light.turn_on'],
        ['integration', 'c1 Philips', 'c1']
      ] as const
    ).map(async ([type, query, id]) => {
      const ranked = await run(['search', query, '--kind', type]);
      const native = await run(['get', type, '--search', query]);
      assert.equal(native.stderr, '');
      assert.deepEqual(
        JSON.parse(ranked.stdout).map((hit: Hit) => hit.id),
        [id]
      );
      const rows = JSON.parse(native.stdout);
      assert.deepEqual(
        rows.map((hit: Hit) => hit.id),
        [id]
      );
      assert.equal('score' in rows[0], false);
    })
  );
  assert.ok(
    !ha.sent.some((message) =>
      ['manifest/list', 'entity/source', 'input_boolean/list'].includes(String(message['type']))
    )
  );
});

test('text filters keep native order and no default cap, rejecting blank text offline', async () => {
  const { run, ha, store } = await baseSetup();
  assert.equal((await run(['get', 'label', '--search', '   '])).exitCode, 252);
  assert.deepEqual(ha.urls, []);
  for (let i = 0; i < 22; i++) store.labels.push({ label_id: `a${i}`, name: `Guest ${i}` });
  store.labels.push({ label_id: 'guest', name: 'Guest' });
  const args = ['get', 'label', '--search', 'guest'];
  const rows = JSON.parse((await run(args)).stdout);
  assert.equal(rows.length, 23);
  assert.equal(rows.at(-1).id, 'guest');
  assert.equal(JSON.parse((await run([...args, '--limit', '1'])).stdout)[0].id, 'a0');
  assert.deepEqual(JSON.parse((await run([...args, '--count'])).stdout), { count: 23 });
});

test('a multi-token search finds an entity by name and area', async () => {
  const { search, run } = await discoverySetup();
  const hits = (await search('kitchen ceiling')).json() as Hit[];
  const entity = hits.find((hit) => hit.kind === 'entity');
  assert.ok(entity);
  assert.equal(entity.id, 'light.kitchen');
  assert.equal(entity.state, 'on');
  assert.equal(entity.area, 'kitchen');
  assert.equal(JSON.parse((await run(['get', entity.kind, entity.id])).stdout).id, entity.id);
});

test('exact ids, id prefixes and exact names rank above word matches', async () => {
  const { search } = await discoverySetup();
  const exact = (await search('kitchen')).json() as Hit[];
  assert.deepEqual(
    exact[0],
    { kind: 'area', id: 'kitchen', name: 'Kitchen', score: 4 },
    'the area id is the query'
  );
  const prefix = (await search('light')).json() as Hit[];
  assert.equal(prefix[0]?.id, 'light.kitchen');
  assert.equal(prefix[0]?.score, 3);
  const byName = (await search('hall temperature')).json() as Hit[];
  assert.equal(byName[0]?.id, 'sensor.hall_temp');
  assert.equal(byName[0]?.score, 2);
});

test('--kind narrows the kinds and --limit caps the output', async () => {
  const { search } = await discoverySetup();
  const hits = (await search('kitchen', '--kind', 'entity')).json() as Hit[];
  assert.ok(hits.every((hit) => hit.kind === 'entity'));
  assert.deepEqual(
    hits.map((hit) => hit.id),
    ['light.kitchen']
  );
  const capped = (await search('turn', '--kind', 'service', '--limit', '1')).json() as Hit[];
  assert.equal(capped.length, 1);
  const types = (await search('turn_on', '--kind', 'service')).json() as Hit[];
  assert.ok(types.every((hit) => hit.kind === 'service'));
});

test('--kind integration matches config entries by entry id, title and domain', async () => {
  const { search } = await discoverySetup();
  const byDomain = (await search('mqtt', '--kind', 'integration')).json() as Hit[];
  assert.deepEqual(byDomain, [{ kind: 'integration', id: 'c2', name: 'MQTT', score: 2 }]);
  const byTitle = (await search('zigbee', '--kind', 'integration')).json() as Hit[];
  assert.deepEqual(byTitle, [{ kind: 'integration', id: 'c3', name: 'Zigbee', score: 2 }]);
  const byId = (await search('c1', '--kind', 'integration')).json() as Hit[];
  assert.deepEqual(byId, [{ kind: 'integration', id: 'c1', name: 'Philips hue', score: 4 }]);
  const defaults = (await search('mqtt')).json() as Hit[];
  assert.ok(defaults.some((hit) => hit.kind === 'integration' && hit.id === 'c2'));
});

test('registry-only entities and disabled devices stay out', async () => {
  const { search, ha } = await discoverySetup();
  assert.deepEqual((await search('unused', '--kind', 'entity')).json(), []);
  assert.deepEqual((await search('strength', '--kind', 'device')).json(), []);
  assert.equal(((await search('plug', '--kind', 'device')).json() as unknown[]).length, 1);
  const devices = fixtures['config/device_registry/list'] as Record<string, unknown>[];
  ha.results['config/device_registry/list'] = devices.map((device) =>
    Object.assign({}, device, { disabled_by: 'config_entry' })
  );
  assert.deepEqual((await search('plug', '--kind', 'device')).json(), []);
});

test('search skips YAML hits before the limit and keeps native lists in entity order', async () => {
  const { run, store, fetch, ha } = await baseSetup();
  store.pushState('automation.a', 'on', { id: 'hello' });
  store.pushState('automation.z', 'on', { id: 'hello_world' });
  store.pushState('automation.extra', 'on', { id: 'other' });
  store.configs.set('automation:hello_world', { alias: 'Hello' });
  assert.deepEqual(
    (await run(['search', 'hello', '--kind', 'automation', '--limit', '1'])).json(),
    [{ kind: 'automation', id: 'hello_world', score: 3 }]
  );
  assert.equal(fetch.requests.length, 2);
  assert.ok(!ha.sent.some((m) => m['type'] === 'lovelace/dashboards/list'));
  const listed = await run(['get', 'automation', '--search', 'hello']);
  assert.deepEqual(
    JSON.parse(listed.stdout).map((row: Hit) => row.id),
    ['hello', 'hello_world']
  );
});

test('helper and dashboard hits match owned entities and titles', async () => {
  const { run, store } = await baseSetup();
  store.dashboards.set('main-panel', {
    url_path: 'main-panel',
    title: 'Guest',
    itemId: 'd1',
    mode: 'storage',
    icon: null,
    require_admin: false,
    show_in_sidebar: true,
    body: null
  });
  store.helpers.set('input_boolean.guest', {
    id: 'guest',
    domain: 'input_boolean',
    settings: { id: 'guest', name: 'Guest' }
  });
  const result = await run(['search', 'guest', '--kind', 'helper', '--kind', 'dashboard']);
  assert.deepEqual(
    JSON.parse(result.stdout).map((hit: Hit) => hit.id),
    ['input_boolean.guest', 'main-panel']
  );
  assert.deepEqual((await run(['get', 'dashboard', '--search', 'guest', '--count'])).json(), {
    count: 1
  });
});

test('configuration search groups paths without printing values or scanning other kinds', async () => {
  const { store, run, ha } = await baseSetup();
  store.pushState('script.report', 'off');
  store.configs.set('script:report', {
    sequence: [
      {
        message: "{{ states('sensor.outdoor') }} private",
        title: 'OUTDOOR sensor',
        parts: ['sensor', 'outdoor']
      }
    ]
  });
  const result = await run(['search', 'outdoor sensor', '--config', '--kind', 'script']);
  assert.deepEqual(result.json(), [
    { kind: 'script', id: 'report', score: 1, paths: ['sequence[0].message', 'sequence[0].title'] }
  ]);
  assert.ok(!ha.sent.some((msg) => msg['type'] === 'lovelace/dashboards/list'));
  assert.deepEqual((await run(['search', 'private', '--kind', 'script'])).json(), []);
});

test('configuration search caps after ranking and fails closed on a denied dashboard read', async () => {
  const { store, run, ha } = await baseSetup();
  for (let i = 0; i < 22; i++) {
    const id = `item_${i}`;
    store.pushState(`script.${id}`, 'on');
    store.configs.set(`script:${id}`, { alias: 'report' });
  }
  const args = ['search', 'report', '--config'];
  assert.equal(JSON.parse((await run(args)).stdout).length, 20);
  store.dashboards.set('test-panel', {
    itemId: 'test',
    url_path: 'test-panel',
    title: 'Report',
    icon: null,
    require_admin: false,
    show_in_sidebar: true,
    mode: 'storage',
    body: {}
  });
  ha.failures['lovelace/config'] = { code: 'unauthorized', message: 'denied' };
  const denied = await run(args);
  assert.equal(denied.stdout, '');
  assert.equal(denied.exitCode, 1);
});

test('invalid queries and flags are usage_error without connecting', async () => {
  const { search, ha } = await discoverySetup();
  await Promise.all(
    [
      ['   '],
      ['light', '--kind', 'bogus'],
      ['light', '--type', 'entity'],
      ['light', '--config', '--kind', 'entity'],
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

test('literal references find missing IDs, scene keys, dashboard cards and services but not text', async () => {
  const { run, store, ha } = await baseSetup();
  const refs = (kind: string, id: string) => run(['related', kind, id, '--references']);
  assert.equal((await refs('integration', 'c1')).exitCode, 252);
  assert.deepEqual(ha.urls, []);
  store.pushState('script.report', 'off');
  store.configs.set('script:report', {
    sequence: [
      {
        action: 'light.turn_on',
        target: {
          entity_id: ['light.gone', 'light.gone', 'all', 'none', "{{ states('light.gone') }}"]
        }
      }
    ]
  });
  store.pushState('scene.runtime', 'off', { id: 'party' });
  store.configs.set('scene:party', { entities: { 'light.gone': { state: 'off' } } });
  store.dashboards.set('my-home', {
    itemId: 'main',
    url_path: 'my-home',
    mode: 'storage',
    title: 'Home',
    icon: null,
    require_admin: false,
    show_in_sidebar: true,
    body: { views: [{ title: 'light.gone', cards: [{ entity: 'light.gone' }] }] }
  });
  const lookup = async (kind: string, id: string) => JSON.parse((await refs(kind, id)).stdout);
  assert.deepEqual((await lookup('entity', 'light.gone')).references, [
    { kind: 'dashboard', id: 'my-home', path: 'views[0].cards[0].entity', evidence: 'literal' },
    { kind: 'scene', id: 'party', path: 'entities.light.gone', evidence: 'literal' },
    { kind: 'script', id: 'report', path: 'sequence[0].target.entity_id[0]', evidence: 'literal' },
    { kind: 'script', id: 'report', path: 'sequence[0].target.entity_id[1]', evidence: 'literal' },
    {
      kind: 'script',
      id: 'report',
      path: 'sequence[0].target.entity_id[4]',
      evidence: 'template',
      function: 'states'
    }
  ]);
  assert.deepEqual((await lookup('service', 'light.turn_on')).references, [
    { kind: 'script', id: 'report', path: 'sequence[0].action', evidence: 'literal' }
  ]);
  assert.partialDeepStrictEqual(await lookup('entity', 'all'), {
    references: [],
    coverage: {
      source: 'deployed',
      complete: false,
      skipped: [{ kind: 'package', reason: 'ssh_not_configured' }]
    }
  });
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
    entity: ['automation.dawn', 'automation.evening'],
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
    domain: ['hue'],
    entity: ['automation.a', 'sensor.outdoor_temperature'],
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

test('related resolves editor IDs in both directions without guessing runtime names', async () => {
  const { related, ha } = await discoverySetup();
  const row = {
    entity_id: 'automation.renamed',
    attributes: { id: 'original' },
    state: 'on',
    last_changed: '2026'
  };
  ha.results['get_states'] = [row];
  ha.results['search/related'] = { automation: ['automation.renamed', 'automation.renamed'] };
  assert.deepEqual((await related('automation', 'original')).json(), { automation: ['original'] });
  assert.equal(
    ha.sent.find((m) => m['type'] === 'search/related')?.['item_id'],
    'automation.renamed'
  );
  assert.match((await related('automation', 'renamed')).stderr, /^not_found/);
  ha.results['get_states'] = [row, { ...row, entity_id: 'automation.duplicate' }];
  assert.match((await related('automation', 'original')).stderr, /^conflict/);
});
