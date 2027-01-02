import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { jsonResponse, setup as baseSetup } from './helpers.ts';

const apiConfig = JSON.parse(
  await readFile(new URL('fixtures/api-config.json', import.meta.url), 'utf8')
) as { components: string[] };
const withConfig = { ...apiConfig, components: [...apiConfig.components, 'config'] };

/** A home whose active context `home` has a token; `respond` answers both requests. */
async function checkSetup(env: Readonly<Record<string, string>> = {}) {
  const { run, fetch, store, ha } = await baseSetup();
  const check = (...args: string[]) => run(['check', ...args], undefined, { env: { ...env } });
  const valid = (body: unknown = { result: 'valid', errors: null, warnings: null }) => {
    fetch.respond = (request) =>
      request.url.endsWith('/api/config') ? jsonResponse(withConfig) : jsonResponse(body);
  };
  return { check, fetch, valid, store, ha, run };
}

test('deployed chart issues distinguish missing statistics, missing entities and failed reads', async () => {
  const { check, valid, store, ha, run } = await checkSetup();
  valid();
  const metadata = 'recorder/get_statistics_metadata';
  ha.results[metadata] = [
    { statistic_id: 'meter:import', source: 'meter', mean_type: 0, has_sum: true }
  ];
  store.dashboards.set('meter-view', {
    itemId: 'main',
    url_path: 'meter-view',
    title: 'Meter',
    mode: 'storage',
    icon: null,
    require_admin: false,
    show_in_sidebar: true,
    body: {
      views: [
        {
          sections: [
            {
              cards: [
                { type: 'statistic', entity: 'meter:import' },
                {
                  type: 'statistics-graph',
                  entities: [
                    'meter:import',
                    { entity: 'meter:import' },
                    { entity: 'meter:missing' },
                    'sensor.missing',
                    'sensor.missing'
                  ]
                },
                { type: 'tile', entity: 'meter:import' }
              ]
            }
          ]
        }
      ]
    }
  });
  const source = { kind: 'dashboard', id: 'meter-view' };
  const graph = 'views[0].sections[0].cards[1].entities';
  assert.deepEqual((await check('--references')).json(), {
    valid: true,
    issues: [
      { ...source, path: `${graph}[2].entity`, target: { kind: 'statistic', id: 'meter:missing' } },
      { ...source, path: `${graph}[3]`, target: { kind: 'entity', id: 'sensor.missing' } },
      { ...source, path: `${graph}[4]`, target: { kind: 'entity', id: 'sensor.missing' } },
      {
        ...source,
        path: 'views[0].sections[0].cards[2].entity',
        target: { kind: 'entity', id: 'meter:import' }
      }
    ]
  });
  assert.match(
    (await check('--references', '--strict')).stderr,
    /^config_invalid: .*entities\[2\].entity: missing statistic "meter:missing"/
  );
  ha.failures[metadata] = { code: 'unknown_command', message: 'Unknown command' };
  const failure = await check('--references');
  assert.equal(failure.stdout, '');
  assert.match(failure.stderr, /^ha_error:.*\nhint: .*Recorder/);
  assert.partialDeepStrictEqual(
    (await run(['related', 'statistic', 'meter:missing', '--references'])).json(),
    { references: [{ ...source, path: `${graph}[2].entity`, evidence: 'literal' }] }
  );
});

test('deployed reference validation distinguishes missing from unavailable and never runs after invalid YAML', async () => {
  const { run, store, fetch, ha } = await baseSetup();
  const respond = fetch.respond;
  let result = 'valid';
  fetch.respond = (request) =>
    request.url.endsWith('/api/config')
      ? jsonResponse(withConfig)
      : request.url.endsWith('/check_config')
        ? jsonResponse({ result })
        : respond(request);
  store.pushState('script.report', 'off');
  store.pushState('light.sleeping', 'unavailable');
  store.configs.set('script:report', {
    sequence: [{ target: { entity_id: ['light.gone', 'light.sleeping', 'none', '{{ dynamic }}'] } }]
  });
  const args = ['check', '--references'];
  assert.deepEqual((await run(['check'])).json(), { valid: true });
  result = 'invalid';
  assert.match((await run(args)).stderr, /^config_invalid/);
  assert.deepEqual(ha.urls, []);
  result = 'valid';
  const checked = await run(args);
  assert.equal(checked.stderr, '');
  assert.deepEqual(checked.json(), {
    valid: true,
    issues: [
      {
        kind: 'script',
        id: 'report',
        path: 'sequence[0].target.entity_id[0]',
        target: { kind: 'entity', id: 'light.gone' }
      }
    ]
  });
  const strict = await run([...args, '--strict']);
  assert.equal(strict.stdout, '');
  assert.match(strict.stderr, /^config_invalid: .*report.*sequence.*light.gone/);
  ha.failures['lovelace/dashboards/list'] = { code: 'unauthorized', message: 'denied' };
  const failed = await run(args);
  assert.equal(failed.exitCode, 1);
  assert.equal(failed.stdout, '');
});

test('a valid configuration prints {"valid": true} and the check is a POST', async () => {
  const { check, fetch, valid } = await checkSetup();
  valid();
  const result = await check();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { valid: true });
  assert.equal(fetch.requests.length, 2);
  const post = fetch.requests[1];
  assert.equal(post?.url, 'https://ha.example/api/config/core/check_config');
  assert.equal(post?.init?.method, 'POST');
  assert.deepEqual(post?.init?.headers, { Authorization: 'Bearer abc.def.ghi' });
});

test('an invalid configuration is config_invalid with empty stdout', async () => {
  const { check, valid } = await checkSetup();
  valid({
    result: 'invalid',
    errors: 'bad config: mqtt section is missing',
    warnings: null
  });
  const result = await check();
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, '');
  assert.match(
    result.stderr,
    /^config_invalid: the configuration is not valid: bad config: mqtt section is missing\n/
  );
  assert.match(result.stderr, /hint: Fix the YAML configuration and run `hactl check` again\./);
});

test('a non-admin token gets ha_error for a 401 on the check itself', async () => {
  const { check, fetch } = await checkSetup();
  fetch.respond = (request) =>
    request.url.endsWith('/api/config')
      ? jsonResponse(withConfig)
      : new Response('', { status: 401 });
  const result = await check();
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^ha_error: .*admin/);
  assert.match(result.stderr, /hint: Store an admin token with `hactl context login home --token`/);
});

test('an instance without the config component fails without sending the check', async () => {
  const { check, fetch } = await checkSetup();
  fetch.respond = () => jsonResponse(apiConfig);
  const result = await check();
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^ha_error: .*`config`/);
  assert.equal(fetch.requests.length, 1);
});

test('a check without an answer within 60 seconds is a timeout', async () => {
  const { check, fetch } = await checkSetup();
  fetch.respond = (request) => {
    if (request.url.endsWith('/api/config')) {
      return jsonResponse(withConfig);
    }
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  };
  const result = await check();
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^timeout: .*check_config.*60 seconds/);
});

test('strict check refuses warnings without activation and accepts clean results', async () => {
  const { check, fetch, valid } = await checkSetup();
  valid({ result: 'valid', warnings: 'Package heating failed to merge' });
  const result = await check('--strict');
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^config_invalid: .*heating failed to merge/);
  assert.equal(fetch.requests.length, 2);
  valid({ result: 'valid', warnings: '' });
  assert.deepEqual((await check('--strict')).json(), { valid: true });
});

test('a valid configuration with warnings prints them', async () => {
  const { check, valid } = await checkSetup();
  valid({
    result: 'valid',
    errors: null,
    warnings: 'Home Assistant Yellow: uses_board'
  });
  const result = await check();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    valid: true,
    warnings: 'Home Assistant Yellow: uses_board'
  });
});

test('get integration <id> --diagnostics prints the entry download unchanged', async () => {
  const download = {
    data: {
      node_1: { available: true, attributes: { '0/40/6': 'Bedroom light' } },
      node_7: { available: false, attributes: { '1/89/0': 'Thermostat' } }
    },
    issues: []
  };
  const { run, ha, store } = await baseSetup();
  ha.results = {
    'config_entries/get': [
      { entry_id: 'e-matter', domain: 'matter', title: 'Matter', state: 'loaded' }
    ]
  };
  store.diagnosticsSupport = [{ domain: 'matter', handlers: { config_entry: true, device: true } }];
  store.diagnostics['e-matter'] = download;
  const result = await run(['get', 'integration', 'e-matter', '--diagnostics']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), download);
});

test('an entry whose integration offers no diagnostics fails not_found', async () => {
  const { run, ha, store } = await baseSetup();
  ha.results = {
    'config_entries/get': [{ entry_id: 'e-hue', domain: 'hue', title: 'Hue', state: 'loaded' }]
  };
  store.diagnosticsSupport = [{ domain: 'matter', handlers: { config_entry: true, device: true } }];
  const result = await run(['get', 'integration', 'e-hue', '--diagnostics']);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'not_found: integration "e-hue" offers no diagnostics\n');
});

test('get device <id> --diagnostics prints one item per offering entry', async () => {
  const download = { data: { node: { attributes: { '0/40/6': 'Bedroom light' } } } };
  const { run, ha, store } = await baseSetup();
  ha.results = {
    'config/device_registry/list': [
      { id: 'd-matter', name: 'Bedroom light', config_entries: ['e-matter'] }
    ],
    'config_entries/get': [
      { entry_id: 'e-matter', domain: 'matter', title: 'Matter', state: 'loaded' }
    ]
  };
  store.diagnosticsSupport = [{ domain: 'matter', handlers: { config_entry: true, device: true } }];
  store.diagnostics['e-matter/d-matter'] = download;
  const result = await run(['get', 'device', 'd-matter', '--diagnostics']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [{ entry: 'e-matter', domain: 'matter', diagnostics: download }]);
});

test('a device with no entry offering device diagnostics fails not_found', async () => {
  const { run, ha, store } = await baseSetup();
  ha.results = {
    'config/device_registry/list': [{ id: 'd-hue', name: 'Hue lamp', config_entries: ['e-hue'] }],
    'config_entries/get': [{ entry_id: 'e-hue', domain: 'hue', title: 'Hue', state: 'loaded' }]
  };
  store.diagnosticsSupport = [{ domain: 'matter', handlers: { config_entry: true, device: true } }];
  const result = await run(['get', 'device', 'd-hue', '--diagnostics']);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'not_found: device "d-hue" offers no diagnostics\n');
});

test('--diagnostics without an ID is a usage_error without connecting', async () => {
  const { run, ha } = await baseSetup();
  const cases = [
    ['get', 'integration', '--diagnostics'],
    ['get', 'device', '--diagnostics']
  ] as const;
  await Promise.all(
    cases.map(async (args) => {
      const result = await run(args);
      assert.match(result.stderr, /^usage_error: /, args.join(' '));
      assert.equal(result.stdout, '', args.join(' '));
    })
  );
  assert.equal(ha.urls.length, 0);
});

test('--diagnostics combined with a filter is a usage_error without connecting', async () => {
  const { run, ha } = await baseSetup();
  const cases = [
    ['get', 'device', 'd1', '--diagnostics', '--area', 'kitchen'],
    ['get', 'integration', 'e1', '--diagnostics', '--domain', 'mqtt'],
    ['get', 'integration', 'e1', '--diagnostics', '--limit', '1']
  ] as const;
  await Promise.all(
    cases.map(async (args) => {
      const result = await run(args);
      assert.match(result.stderr, /^usage_error: /, args.join(' '));
      assert.equal(result.stdout, '', args.join(' '));
    })
  );
  assert.equal(ha.urls.length, 0);
});
