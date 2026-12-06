import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { FakeHa, FakeKeychain, haFixtures, hactl, tempDir } from './helpers.ts';

const fixtures = await haFixtures();
const now = new Date('2026-01-01T09:00:00.000Z');

/** A home whose active context `home` has a token the fake HA accepts, with the standard registries. */
async function setup() {
  const home = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, 'contexts.json'),
    JSON.stringify({
      contexts: [{ name: 'home', url: 'https://ha.example', install: { type: 'haos' } }]
    })
  );
  await writeFile(join(folder, 'config.json'), JSON.stringify({ context: 'home' }));
  const keychain = new FakeKeychain();
  const ha = new FakeHa();
  keychain.tokens.set('home', ha.token);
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

test('several entities keep the answer order; entities without data are left out', async () => {
  const { history, ha } = await setup();
  ha.results['history/history_during_period'] = {
    'light.kitchen': [{ s: 'on', lu: 1_767_260_000 }]
  };
  const result = await history('sensor.hall_temp', 'light.kitchen');
  assert.deepEqual(result.json(), [
    { id: 'light.kitchen', changes: [{ time: '2026-01-01T09:33:20.000Z', state: 'on' }] }
  ]);
  const sent = ha.sent.find((message) => message['type'] === 'history/history_during_period');
  assert.deepEqual(sent?.['entity_ids'], ['sensor.hall_temp', 'light.kitchen']);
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

test('--limit rejects bad numbers', async () => {
  const { history } = await setup();
  await Promise.all(
    ['0', '-1', '1.5', 'x'].map(async (n) => {
      const result = await history('sensor.hall_temp', '--limit', n);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /limit/);
    })
  );
});

test('a past window with a future end is accepted and sent as UTC', async () => {
  const { history, ha } = await setup();
  await history(
    'sensor.hall_temp',
    '--since',
    '2026-01-01T08:00:00Z',
    '--until',
    '2026-01-01T10:00:00Z'
  );
  const sent = ha.sent.find((message) => message['type'] === 'history/history_during_period');
  assert.equal(sent?.['start_time'], '2026-01-01T08:00:00.000Z');
  assert.equal(sent?.['end_time'], '2026-01-01T10:00:00.000Z');
});

test('password-helper states and attribute secrets are redacted', async () => {
  const { history, ha } = await setup();
  ha.results['get_states'] = [
    {
      entity_id: 'input_text.alarm',
      state: 'hunter2',
      attributes: { mode: 'password' },
      last_changed: '2026'
    },
    ...((fixtures['get_states'] as unknown[]) ?? [])
  ];
  ha.results['history/history_during_period'] = {
    'input_text.alarm': [
      { s: 'hunter2', a: { mode: 'password' }, lu: 1_767_260_000 },
      { s: 'secret2', a: { mode: 'password' }, lu: 1_767_260_500 }
    ]
  };
  const result = await history('input_text.alarm', '--attributes');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    {
      id: 'input_text.alarm',
      changes: [
        { time: '2026-01-01T09:33:20.000Z', state: 'REDACTED', attributes: { mode: 'password' } },
        { time: '2026-01-01T09:41:40.000Z', state: 'REDACTED', attributes: { mode: 'password' } }
      ]
    }
  ]);
});

test('a history request error redacts secrets from current states', async () => {
  const { history, ha } = await setup();
  ha.results['get_states'] = [
    {
      entity_id: 'input_text.alarm',
      state: 'synthetic-marker',
      attributes: { mode: 'password' },
      last_changed: '2026'
    }
  ];
  ha.failures['history/history_during_period'] = 'unexpected value synthetic-marker';
  const result = await history('input_text.alarm');
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^ha_error: .*unexpected value REDACTED/);
  assert.doesNotMatch(result.stderr, /synthetic-marker/);
});

test('a states read failure aborts before history is queried', async () => {
  const { history, ha } = await setup();
  ha.failures['get_states'] = 'broken';
  const result = await history('sensor.hall_temp');
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^ha_error: get_states failed/);
  assert.equal(
    ha.sent.some((message) => message['type'] === 'history/history_during_period'),
    false
  );
});

test('a missing reply to the history query fails with timeout and a hint', async () => {
  const home = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, 'contexts.json'),
    JSON.stringify({
      contexts: [{ name: 'home', url: 'https://ha.example', install: { type: 'haos' } }]
    })
  );
  await writeFile(join(folder, 'config.json'), JSON.stringify({ context: 'home' }));
  const keychain = new FakeKeychain();
  const silent = new FakeHa();
  keychain.tokens.set('home', silent.token);
  silent.results = { ...fixtures };
  const connecting = silent.connect;
  silent.connect = (url, events) => {
    const socket = connecting(url, events);
    return {
      ...socket,
      send: (data) => void (data.includes('history/history_during_period') || socket.send(data))
    };
  };
  const result = await hactl(['history', 'sensor.hall_temp'], {
    home,
    keychain,
    ha: silent,
    now
  });
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^timeout: /);
  assert.match(result.stderr, /hint: Narrow the window/);
});
