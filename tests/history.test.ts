import assert from 'node:assert/strict';
import { test } from 'node:test';
import { haFixtures, hactl, setup as baseSetup } from './helpers.ts';

const fixtures = await haFixtures();
const now = new Date('2026-01-01T09:00:00.000Z');

/** A home whose active context `home` has a token the fake HA accepts, with the standard registries. */
async function setup() {
  const env = await baseSetup();
  const { ha } = env;
  const { keychain } = env;
  const { home } = env;
  ha.results = { ...fixtures, 'history/history_during_period': {} };
  const history = (...args: string[]) => hactl(['history', ...args], { home, keychain, ha, now });
  return { history, ha };
}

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

test('an unreadable, future or reversed window is a usage_error without connecting', async () => {
  const { history, ha } = await setup();
  await Promise.all(
    [
      ['--since', 'nope'],
      ['--since', '1h', '--until', '2h'],
      ['--since', '2027-01-01']
    ].map(async (args) => {
      const result = await history('sensor.hall_temp', ...args);
      assert.equal(result.stdout, '', args.join(' '));
      assert.match(result.stderr, /^usage_error/, args.join(' '));
    })
  );
  assert.deepEqual(ha.urls, []);
});
