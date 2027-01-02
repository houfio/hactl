import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { tempDir } from '../temp-dir.ts';
import { setup as baseSetup } from './helpers.ts';

const metadata = 'recorder/get_statistics_metadata';
const samples = 'recorder/statistics_during_period';
const meter = {
  statistic_id: 'meter:import',
  source: 'meter',
  name: null,
  mean_type: 0,
  has_sum: true,
  display_unit_of_measurement: 'kWh',
  statistics_unit_of_measurement: 'Wh',
  unit_class: 'energy'
};
const sensor = {
  statistic_id: 'sensor.wind',
  source: 'recorder',
  name: 'Wind direction',
  mean_type: 2,
  has_sum: false
};
async function setup() {
  const env = await baseSetup();
  env.ha.results[metadata] = [sensor, meter];
  return env;
}

test('apply and sync resolve changed dashboard charts once from metadata, not samples', async () => {
  const { run, ha, store } = await setup();
  store.pushState('sensor.live', 'unavailable');
  const apply = ['apply', 'dashboard', 'meter-view', '--file', '-'];
  const push = ['sync', 'push'];
  const cwd = await tempDir();
  await mkdir(join(cwd, 'dashboards'));
  const file = join(cwd, 'dashboards', 'meter-view.yaml');
  const doc = (id: string) =>
    JSON.stringify({
      title: 'Meter',
      config: {
        views: [
          {
            cards: [
              { type: 'statistic', entity: id },
              {
                type: 'statistics-graph',
                entities: [id, { entity: id }, 'sensor.wind', 'sensor.live', id]
              }
            ]
          }
        ]
      }
    });
  const valid = doc('meter:import');
  const created = await run(apply, valid);
  assert.equal(created.exitCode, 0, created.stderr);
  assert.equal(ha.sent.filter((m) => m['type'] === metadata).length, 1);
  assert.equal(
    (await run(['sync', 'pull', 'dashboard', 'meter-view'], undefined, { cwd })).exitCode,
    0
  );
  const invalid = doc('meter:missing');
  await writeFile(file, invalid);
  const issues = [
    'cards[0].entity',
    'cards[1].entities[0]',
    'cards[1].entities[4]',
    'cards[1].entities[1].entity'
  ].map((path) => ({
    path: `views[0].${path}`,
    target: { kind: 'statistic', id: 'meter:missing' }
  }));
  assert.partialDeepStrictEqual((await run([...apply, '--dry-run'], invalid)).json(), {
    operation: 'update',
    issues
  });
  assert.partialDeepStrictEqual((await run([...push, '--dry-run'], undefined, { cwd })).json(), [
    { operation: 'update', issues }
  ]);
  const checked = await run(['check', '--workspace', '--references'], undefined, { cwd });
  assert.deepEqual(
    JSON.parse(checked.stdout)
      .issues.map((issue: { path: string }) => issue.path)
      .sort(),
    issues.map((issue) => issue.path).sort()
  );
  assert.match(
    (await run(apply, invalid)).stderr,
    /^not_found: statistic "meter:missing".*cards\[0\].entity/
  );
  assert.match(
    (await run(push, undefined, { cwd })).stderr,
    /^not_found: statistic "meter:missing"/
  );
  assert.deepEqual(store.dashboards.get('meter-view')?.body, JSON.parse(valid).config);
  await writeFile(file, valid.replace('Meter', 'Costs'));
  ha.failures[metadata] = { code: 'unknown_command', message: 'Unknown command' };
  assert.match(
    (await run([...push, '--allow-unknown-refs'], undefined, { cwd })).stderr,
    /^ha_error:.*\nhint: .*Recorder/
  );
  assert.match((await run([...apply, '--dry-run'], valid)).stderr, /^ha_error:/);
  delete ha.failures[metadata];
  const updated = await run(push, undefined, { cwd });
  assert.equal(updated.exitCode, 0, updated.stderr);
  assert.equal(store.dashboards.get('meter-view')?.title, 'Costs');
  assert.ok(!ha.sent.some((m) => m['type'] === samples));
});

test('ordinary dashboard entities never consult Recorder, even for a known external ID', async () => {
  const { run, ha, store } = await setup();
  store.pushState('sensor.live', '0');
  ha.failures[metadata] = { code: 'unknown_command', message: 'Unknown command' };
  const doc = {
    title: 'Home',
    config: {
      views: [
        {
          cards: [
            { type: 'statistic', entity: 'sensor.live' },
            { type: 'tile', entity: 'meter:import' },
            { type: 'history-graph', entities: [{ entity: 'sensor.wind' }] },
            {
              type: 'statistics-graph',
              entities: ['{{ dynamic }}', 'none', 'sensor.live'],
              tap_action: { entity: 'meter:import' }
            }
          ]
        }
      ]
    }
  };
  const preview = await run(
    ['apply', 'dashboard', 'my-home', '--file', '-', '--dry-run'],
    JSON.stringify(doc)
  );
  assert.partialDeepStrictEqual(preview.json(), {
    issues: [
      { target: { kind: 'entity', id: 'meter:import' }, path: 'views[0].cards[1].entity' },
      {
        target: { kind: 'entity', id: 'sensor.wind' },
        path: 'views[0].cards[2].entities[0].entity'
      },
      {
        target: { kind: 'entity', id: 'meter:import' },
        path: 'views[0].cards[3].tap_action.entity'
      }
    ]
  });
  assert.ok(!ha.sent.some((m) => m['type'] === metadata));
});

test('metadata distinguishes unsupported Recorder, permissions and an invalid row', async () => {
  const { run, ha } = await setup();
  const get = () => run(['get', 'statistic']);
  ha.failures[metadata] = { code: 'unknown_command', message: 'Unknown command' };
  assert.match((await get()).stderr, /^ha_error:.*\nhint: .*Recorder/);
  ha.failures[metadata] = { code: 'unauthorized', message: 'Denied' };
  assert.match((await get()).stderr, /admin token/);
  delete ha.failures[metadata];
  ha.results[metadata] = [sensor, { ...meter, mean_type: 99 }];
  const malformed = await get();
  assert.match(malformed.stderr, /^ha_error/);
  assert.equal(malformed.stdout, '');
});

test('statistic summaries, targeted detail and filters use output units without sample reads', async () => {
  const { ha, run } = await setup();
  const get = (...args: string[]) => run(['get', 'statistic', ...args]);
  const first = { id: 'meter:import', source: 'meter', unit: 'kWh', mean: 'none', sum: true };
  assert.deepEqual((await get()).json(), [
    first,
    { id: 'sensor.wind', source: 'recorder', name: 'Wind direction', mean: 'circular', sum: false }
  ]);
  assert.deepEqual((await get('--limit', '1')).json(), [first]);
  assert.deepEqual(
    (await get('--source', 'meter', '--unit', 'kWh', '--search', 'IMPORT meter', '--count')).json(),
    { count: 1 }
  );
  assert.deepEqual((await get('--unit', 'Wh')).json(), []);
  assert.deepEqual((await get('meter:import')).json(), {
    ...first,
    storedUnit: 'Wh',
    unitClass: 'energy'
  });
  assert.deepEqual(ha.sent.at(-1)?.['statistic_ids'], ['meter:import']);
  assert.match((await get('unknown')).stderr, /^not_found/);
  assert.ok(!ha.sent.some((m) => m['type'] === samples));
});

test('statistic search is explicit, shares ranking and never reads samples', async () => {
  const { ha, store, run } = await setup();
  store.pushState('sensor.wind', '12');
  const args = ['search', 'sensor.wind', '--kind', 'statistic'];
  assert.equal((await run([...args, '--config'])).exitCode, 252);
  assert.deepEqual(ha.urls, []);
  assert.equal((await run(['search', 'sensor.wind'])).exitCode, 0);
  assert.ok(!ha.sent.some((m) => m['type'] === metadata));
  const mixed = [...args, '--kind', 'entity'];
  const hits = JSON.parse((await run(mixed)).stdout);
  assert.deepEqual(
    hits.map((hit: { kind: string }) => hit.kind),
    ['entity', 'statistic']
  );
  assert.equal(JSON.parse((await run(['get', hits[1].kind, hits[1].id])).stdout).id, 'sensor.wind');
  assert.deepEqual((await run([...mixed, '--limit', '1'])).json(), hits.slice(0, 1));
  assert.deepEqual((await run(['search', 'meter kWh', '--kind', 'statistic'])).json(), [
    { kind: 'statistic', id: 'meter:import', score: 1 }
  ]);
  ha.failures[metadata] = { code: 'unauthorized', message: 'Denied' };
  const refused = await run(mixed);
  assert.equal(refused.exitCode, 1);
  assert.equal(refused.stdout, '');
  assert.ok(!ha.sent.some((m) => m['type'] === samples));
});

test('statistic filters reject individual IDs offline', async () => {
  const { ha, run } = await setup();
  await Promise.all(
    ['--source', '--unit', '--search'].map(async (flag) => {
      assert.equal((await run(['get', 'statistic', 'meter:import', flag, 'value'])).exitCode, 252);
    })
  );
  assert.deepEqual(ha.urls, []);
});

test('invalid period options and windows fail before connecting', async () => {
  const { run, ha } = await setup();
  await Promise.all(
    [
      ['--metric', 'sum'],
      ['--summary', '--limit', '1'],
      ['--summary', '--attributes'],
      ['--summary', '--all-changes'],
      ['--period', 'day', '--summary'],
      ['--period', 'hour', '--summary'],
      ['--period', 'quarter'],
      ['--period', 'day', '--metric', 'total'],
      ['--period', 'day', '--attributes'],
      ['--period', 'hour', '--all-changes'],
      ['--period', 'week', '--since', '1h', '--until', '2h']
    ].map(async (args) => {
      const result = await run(['history', 'meter:import', ...args]);
      assert.equal(result.exitCode, 252, args.join(' '));
      if (args.includes('--summary') && args.includes('--period'))
        assert.match(result.stderr, /--summary alone/);
      assert.equal(result.stdout, '');
    })
  );
  assert.deepEqual(ha.urls, []);
});

const summary = ['history', 'meter:import', '--summary'];
test('only summaries without bounds use the previous 24 completed hours', async () => {
  const { run, ha } = await setup();
  ha.results[samples] = {};
  const options = { now: Temporal.Instant.from('2026-01-02T12:15:32.123456Z') };
  const result = await run(summary, undefined, options);
  assert.partialDeepStrictEqual(result.json(), [
    {
      start: '2026-01-01T12:00:00.000Z',
      end: '2026-01-02T12:00:00.000Z',
      expected: 24,
      missing: 24,
      excluded: []
    }
  ]);
  await run([...summary, '--since', '2h'], undefined, options);
  assert.partialDeepStrictEqual(ha.sent.at(-1), {
    start_time: '2026-01-02T10:15:32.123Z',
    end_time: '2026-01-02T12:15:32.123Z'
  });
  await run([...summary, '--until', '1h'], undefined, options);
  assert.partialDeepStrictEqual(ha.sent.at(-1), {
    start_time: '2026-01-02T10:15:32.123Z',
    end_time: '2026-01-02T11:15:32.123Z'
  });
});

test('coverage uses exactly the millisecond bounds sent to Recorder', async () => {
  const { run, ha } = await setup();
  ha.results[samples] = { 'meter:import': [{ start: 0, end: 3600000, sum: 0 }] };
  const result = await run([
    ...summary,
    '--since',
    '1970-01-01T00:00:00.000001Z',
    '--until',
    '1970-01-01T02:00:00.000001Z'
  ]);
  const start = '1970-01-01T00:00:00.000Z',
    end = '1970-01-01T02:00:00.000Z';
  assert.partialDeepStrictEqual(ha.sent.at(-1), { start_time: start, end_time: end });
  assert.partialDeepStrictEqual(result.json(), [
    { start, end, first: start, expected: 2, recorded: 1, excluded: [] }
  ]);
});
test('default coverage does not report unsupported metrics or absent reset events as gaps', async () => {
  const { ha, run } = await setup();
  const options = { now: Temporal.Instant.from('1970-01-01T01:00Z') };
  const hour = { start: 0, end: 3600000 };
  ha.results[samples] = {
    'meter:import': [{ ...hour, state: 0, sum: 0, change: 0 }],
    'sensor.wind': [{ ...hour, mean: 2, min: 0 }]
  };
  const reports = JSON.parse((await run([...summary, 'sensor.wind'], undefined, options)).stdout);
  assert.deepEqual(reports[0].missingMetrics, {});
  assert.deepEqual(reports[1].missingMetrics, { max: 1 });
  const explicit = JSON.parse(
    (await run([...summary, '--metric', 'mean'], undefined, options)).stdout
  );
  assert.deepEqual(explicit[0].missingMetrics, { mean: 1 });
});
test('hourly summaries count intervals, preserve zeros and never backfill latest fields', async () => {
  const { run, ha } = await setup();
  const now = Temporal.Instant.from('2026-01-01T06:15Z');
  const at = (h: number) =>
    now.round({ smallestUnit: 'hour', roundingMode: 'floor' }).subtract({ hours: 6 - h })
      .epochMilliseconds;
  const row = (h: number) => ({ start: at(h), end: at(h + 1) });
  const final = { ...row(4), state: 0, sum: 0, change: null };
  ha.results[samples] = {
    'meter:import': [final, { ...row(1), state: 1, change: 3, sum: 9 }, final]
  };
  const args = [
    'history',
    'meter:import',
    'sensor.wind',
    'meter:import',
    '--summary',
    '--since',
    '2026-01-01T00:00Z',
    '--until',
    '2026-01-01T09:00Z',
    '--metric',
    'state',
    '--metric',
    'sum',
    '--metric',
    'change'
  ];
  const result = await run(args, undefined, { now });
  assert.equal(result.exitCode, 0, result.stderr);
  const [a, b, ...rest] = JSON.parse(result.stdout);
  const stamp = (n: number) => `2026-01-01T0${n}:00:00.000Z`;
  assert.deepEqual(a, {
    id: 'meter:import',
    unit: 'kWh',
    storedUnit: 'Wh',
    first: stamp(1),
    last: stamp(4),
    latest: { sum: 0, state: 0 },
    start: stamp(0),
    end: stamp(9),
    expected: 6,
    recorded: 2,
    missing: 4,
    missingMetrics: { change: 1 },
    gaps: [
      { start: stamp(0), end: stamp(1) },
      { start: stamp(2), end: stamp(4) },
      { start: stamp(5), end: stamp(6) }
    ],
    excluded: [
      { start: stamp(6), end: stamp(7), reason: 'open' },
      { start: stamp(7), end: stamp(9), reason: 'future' }
    ]
  });
  assert.deepEqual(rest, []);
  assert.equal(b.id, 'sensor.wind');
  assert.equal(b.missing, 6);
  assert.deepEqual(b.gaps, [{ start: stamp(0), end: stamp(6) }]);
  assert.ok(!('first' in b || 'last' in b || 'latest' in b));
  assert.deepEqual(
    ha.sent.map((m) => m['type']),
    ['auth', metadata, samples]
  );
});

test('summary rejects malformed intervals, conflicting samples and unavailable Recorder', async () => {
  const { ha, run } = await setup();
  const now = Temporal.Instant.from('1970-01-01T01:00Z');
  const row = { start: 0, end: 3600000, sum: 1 };
  for (const bad of [
    { ...row, sum: 2 },
    { ...row, end: 1 },
    { ...row, start: 1, end: 3600001 }
  ]) {
    ha.results[samples] = { 'meter:import': [row, bad] };
    // eslint-disable-next-line no-await-in-loop -- Replace the fixture between calls.
    const res = await run(summary, undefined, { now });
    assert.match(res.stderr, /ha_error:/);
    assert.equal(res.stdout, '');
  }
  ha.failures[samples] = { code: 'unknown_command', message: 'Unknown command' };
  assert.match((await run(summary)).stderr, /ha_error:/);
  ha.results[metadata] = [];
  assert.match((await run(summary)).stderr, /not_found:/);
});

for (const [date, zone, hours] of [
  ['2026-03-30', 'Europe/Vienna', 23],
  ['2026-10-26', 'Europe/Vienna', 25],
  ['2026-04-01', 'Asia/Kathmandu', 23]
] as const) {
  test(`HA calendar ${zone} before ${date} contains ${hours} complete Recorder hours`, async () => {
    const { ha, run } = await setup();
    ha.results['get_config'] = { time_zone: zone };
    ha.results[samples] = {};
    const now = Temporal.Instant.from(`${date}T12:00Z`);
    const result = await run([...summary, '--since', 'yesterday', '--until', 'today'], undefined, {
      now
    });
    const [report] = JSON.parse(result.stdout);
    assert.equal(report.expected, hours);
    assert.equal(report.missing, hours);
    assert.equal(report.excluded.length, zone === 'Asia/Kathmandu' ? 2 : 0);
    assert.equal(ha.sent.at(-1)?.['start_time'], report.start);
    assert.equal(ha.sent.at(-1)?.['end_time'], report.end);
  });
}

test('all native periods accept repeated metrics and send HA names once', async () => {
  await Promise.all(
    ['5minute', 'hour', 'day', 'week', 'month', 'year'].map(async (period) => {
      const { run, ha } = await setup();
      ha.results[samples] = {};
      const flags = ['min', 'max', 'mean', 'state', 'sum', 'lastReset', 'change', 'mean'].flatMap(
        (metric) => ['--metric', metric]
      );
      const result = await run(['history', 'sensor.wind', '--period', period, ...flags]);
      assert.equal(result.exitCode, 0, result.stderr);
      const sent = ha.sent.at(-1);
      assert.equal(sent?.['period'], period);
      assert.deepEqual(sent?.['types'], [
        'mean',
        'min',
        'max',
        'sum',
        'state',
        'change',
        'last_reset'
      ]);
    })
  );
});

test('period history validates all IDs first, without consulting live entities', async () => {
  const { ha, run } = await setup();
  const args = ['history', 'meter:import', 'light.kitchen', '--period', 'day'];
  const missing = await run(args);
  assert.match(missing.stderr, /^not_found: .*light.kitchen/);
  assert.equal(missing.stdout, '');
  assert.deepEqual(
    ha.sent.map((m) => m['type']),
    ['auth', metadata]
  );
  ha.failures[metadata] = { code: 'unknown_command', message: 'Unsupported' };
  assert.match((await run(args)).stderr, /hint: .*Recorder/);
});

test('mixed series use one window and preserve request order, HA change, and empty series', async () => {
  const { run, ha } = await setup();
  const start = '2026-03-28T23:00:00.000Z';
  const end = '2026-03-29T22:00:00.000Z';
  ha.results[samples] = {
    'meter:import': [
      {
        start: Temporal.Instant.from(start).epochMilliseconds,
        end: Temporal.Instant.from(end).epochMilliseconds,
        sum: 150,
        change: 0
      }
    ]
  };
  const ids = ['meter:import', 'sensor.wind'];
  const result = await run([
    'history',
    ...ids,
    'meter:import',
    '--period',
    'day',
    '--since',
    start,
    '--until',
    end,
    '--metric',
    'change'
  ]);
  assert.equal(result.stderr, '');
  assert.deepEqual(result.json(), [
    { id: 'meter:import', unit: 'kWh', statistics: [{ start, end, change: 0 }] },
    { id: 'sensor.wind', statistics: [] }
  ]);
  assert.deepEqual(
    ha.sent.map((m) => m['type']),
    ['auth', metadata, samples]
  );
  assert.deepEqual(ha.sent[1]?.['statistic_ids'], ids);
  assert.deepEqual(ha.sent[2], {
    type: samples,
    id: ha.sent[2]?.['id'],
    start_time: start,
    end_time: end,
    period: 'day',
    statistic_ids: ids,
    types: ['change']
  });
});

test('default metrics keep numbers, convert milliseconds and limit each series independently', async () => {
  const { run, ha } = await setup();
  const rows = [2, 1, 3].map((i) => ({
    start: i * 3600000,
    end: (i + 1) * 3600000,
    min: 0,
    max: null,
    mean: i,
    last_reset: i === 3 ? 0 : null
  }));
  ha.results[samples] = {
    'sensor.wind': rows,
    'meter:import': [{ ...rows[0], sum: 42, state: 4, change: 1.5 }]
  };
  const result = await run([
    'history',
    'sensor.wind',
    'meter:import',
    '--period',
    'hour',
    '--limit',
    '2'
  ]);
  assert.equal(result.stderr, '');
  const from = '1970-01-01T02:00:00.000Z',
    to = '1970-01-01T03:00:00.000Z';
  const first = { start: from, end: to, min: 0, mean: 2 };
  assert.deepEqual(result.json(), [
    {
      id: 'sensor.wind',
      statistics: [
        first,
        {
          start: to,
          end: '1970-01-01T04:00:00.000Z',
          min: 0,
          mean: 3,
          lastReset: '1970-01-01T00:00:00.000Z'
        }
      ]
    },
    { id: 'meter:import', unit: 'kWh', statistics: [{ ...first, sum: 42, state: 4, change: 1.5 }] }
  ]);
});
