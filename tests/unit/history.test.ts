import assert from 'node:assert/strict';
import { test } from 'node:test';
import { haFixtures, setup as baseSetup } from './helpers.ts';

const fixtures = await haFixtures();
const now = Temporal.Instant.from('2026-01-01T09:00:00.000Z');

async function setup() {
  const { ha, run } = await baseSetup();
  ha.results = { ...fixtures, 'history/history_during_period': {} };
  const history = (...args: string[]) => run(['history', ...args], undefined, { now });
  return { history, ha };
}

test('calendar windows share HA civil dates across recorder commands and reject unusable zones', async () => {
  const { ha, run } = await baseSetup();
  ha.results = {
    ...fixtures,
    get_config: { time_zone: 'America/Los_Angeles' },
    'history/history_during_period': {},
    'logbook/get_events': []
  };
  const flags = ['--since', 'yesterday', '--until', 'today'];
  const options = { now: Temporal.Instant.from('2026-03-10T02:00Z') };
  const raw = ['history', 'sensor.hall_temp'];
  for (const res of [
    await run([...raw, ...flags], undefined, options),
    await run(['logbook', ...flags], undefined, options)
  ])
    assert.equal(res.exitCode, 0, res.stderr);
  const queries = ha.sent.filter((m) => m['start_time']);
  assert.equal(queries.length, 2);
  for (const row of queries)
    assert.partialDeepStrictEqual(row, {
      start_time: '2026-03-08T08:00:00.000Z',
      end_time: '2026-03-09T07:00:00.000Z'
    });
  ha.sent.length = 0;
  assert.match(
    (await run([...raw, '--since', 'today', '--until', 'yesterday'])).stderr,
    /usage_error/
  );
  assert.deepEqual(ha.sent, []);
  assert.match(
    (await run([...raw, '--since', 'today', '--until', '2026-03-09T06:00Z'], undefined, options))
      .stderr,
    /usage_error/
  );
  ha.results['get_config'] = { time_zone: 'Invalid/Zone' };
  assert.match((await run([...raw, ...flags])).stderr, /ha_error/);
  ha.results['get_config'] = {};
  assert.match((await run(['logbook', ...flags])).stderr, /ha_error/);
  assert.ok(ha.sent.every((m) => m['type'] === 'get_config' || m['type'] === 'auth'));
});

test('a change recorded without a state is printed as null, not dropped or refused', async () => {
  const { history, ha } = await setup();
  ha.results['history/history_during_period'] = {
    'sensor.hall_temp': [
      { s: '21.0', lu: 1_767_260_000 },
      { s: null, lu: 1_767_260_500 },
      { s: '21.9', lu: 1_767_261_000 }
    ]
  };
  const result = await history('sensor.hall_temp');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    {
      id: 'sensor.hall_temp',
      changes: [
        { time: '2026-01-01T09:33:20.000Z', state: '21.0' },
        { time: '2026-01-01T09:41:40.000Z', state: null },
        { time: '2026-01-01T09:50:00.000Z', state: '21.9' }
      ]
    }
  ]);
});

test('history sends compact defaults and prints changes oldest first', async () => {
  const { history, ha } = await setup();
  ha.results['history/history_during_period'] = {
    'sensor.hall_temp': [
      { s: '21.0', a: { unit_of_measurement: '°C' }, lu: 1_767_260_000 },
      { s: '21.4', lu: 1_767_260_500 },
      { s: '21.9', lu: 1_767_261_000, lc: 1_767_261_000 }
    ]
  };
  const result = await history('sensor.hall_temp');
  assert.ok(!ha.sent.some((m) => m['type'] === 'get_config'));
  assert.ok(!ha.sent.some((message) => String(message['type']).startsWith('recorder/')));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    {
      id: 'sensor.hall_temp',
      changes: [
        { time: '2026-01-01T09:33:20.000Z', state: '21.0' },
        { time: '2026-01-01T09:41:40.000Z', state: '21.4' },
        { time: '2026-01-01T09:50:00.000Z', state: '21.9' }
      ]
    }
  ]);
  const sent = ha.sent.find((message) => message['type'] === 'history/history_during_period');
  assert.deepEqual(sent, {
    type: 'history/history_during_period',
    start_time: '2026-01-01T08:00:00.000Z',
    end_time: '2026-01-01T09:00:00.000Z',
    entity_ids: ['sensor.hall_temp'],
    significant_changes_only: true,
    minimal_response: true,
    no_attributes: true,
    id: sent?.['id']
  });
});

test('--attributes, --all-changes and --limit adjust the query and output', async () => {
  const { history, ha } = await setup();
  ha.results['history/history_during_period'] = {
    'sensor.hall_temp': [
      { s: '21.0', a: { unit_of_measurement: '°C' }, lu: 1_767_260_000 },
      { s: '21.4', a: { unit_of_measurement: '°C' }, lu: 1_767_260_500 },
      { s: '21.9', a: { unit_of_measurement: '°C' }, lu: 1_767_261_000 }
    ]
  };
  const result = await history('sensor.hall_temp', '--attributes', '--all-changes', '--limit', '2');
  const sent = ha.sent.find((message) => message['type'] === 'history/history_during_period');
  assert.equal(sent?.['significant_changes_only'], false);
  assert.equal(sent?.['minimal_response'], false);
  assert.equal(sent?.['no_attributes'], false);
  assert.deepEqual(result.json(), [
    {
      id: 'sensor.hall_temp',
      changes: [
        {
          time: '2026-01-01T09:41:40.000Z',
          state: '21.4',
          attributes: { unit_of_measurement: '°C' }
        },
        {
          time: '2026-01-01T09:50:00.000Z',
          state: '21.9',
          attributes: { unit_of_measurement: '°C' }
        }
      ]
    }
  ]);
});

test('an unknown entity is not_found before the history is read', async () => {
  const { history, ha } = await setup();
  const result = await history('sensor.nope');
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'not_found: entity "sensor.nope" does not exist\n');
  assert.equal(
    ha.sent.some((message) => message['type'] === 'history/history_during_period'),
    false
  );
});

test('a reversed history window fails before connecting', async () => {
  const { history, ha } = await setup();
  const result = await history('sensor.hall_temp', '--since', '1h', '--until', '2h');
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^usage_error/);
  assert.deepEqual(ha.urls, []);
});
