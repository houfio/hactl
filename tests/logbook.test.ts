import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { FakeHa, FakeKeychain, haFixtures, hactl, tempDir } from './helpers.ts';

const fixtures = await haFixtures();
const now = new Date('2026-01-01T09:00:00.000Z');

const entries = [
  {
    when: 1_767_261_100,
    name: 'Hall light',
    message: 'triggered by state of binary_sensor.hall_motion',
    entity_id: 'automation.hall_light',
    domain: 'automation',
    source: 'state of binary_sensor.hall_motion',
    context_id: '01CTXHALL',
    context_event_type: 'automation_triggered',
    context_entity_id: 'binary_sensor.hall_motion',
    context_state: 'on',
    run_id: 'run-1'
  },
  {
    when: 1_767_261_200,
    entity_id: 'light.kitchen',
    state: 'on',
    context_id: '01CTXHALL',
    context_event_type: 'call_service',
    context_domain: 'light',
    context_service: 'turn_on',
    context_user_id: 'user-anna'
  }
];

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
  ha.results = { ...fixtures, 'logbook/get_events': [] };
  const logbook = (...args: string[]) => hactl(['logbook', ...args], { home, keychain, ha, now });
  return { logbook, ha };
}

test('logbook prints entries oldest first with mapped fields and causes', async () => {
  const { logbook, ha } = await setup();
  ha.results['logbook/get_events'] = [entries[1], entries[0]];
  const result = await logbook();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    {
      time: '2026-01-01T09:51:40.000Z',
      name: 'Hall light',
      message: 'triggered by state of binary_sensor.hall_motion',
      entity: 'automation.hall_light',
      domain: 'automation',
      source: 'state of binary_sensor.hall_motion',
      context: '01CTXHALL',
      run: 'run-1',
      cause: {
        event: 'automation_triggered',
        entity: 'binary_sensor.hall_motion',
        state: 'on'
      }
    },
    {
      time: '2026-01-01T09:53:20.000Z',
      entity: 'light.kitchen',
      state: 'on',
      context: '01CTXHALL',
      cause: { event: 'call_service', service: 'light.turn_on', user: 'user-anna' }
    }
  ]);
  const sent = ha.sent.find((message) => message['type'] === 'logbook/get_events');
  assert.deepEqual(sent, {
    type: 'logbook/get_events',
    start_time: '2026-01-01T08:00:00.000Z',
    end_time: '2026-01-01T09:00:00.000Z',
    id: sent?.['id']
  });
});

test('a null source is omitted from the entry and its cause', async () => {
  const { logbook, ha } = await setup();
  ha.results['logbook/get_events'] = [
    {
      when: 1_767_261_100,
      name: 'Test automation',
      entity_id: 'automation.hactl_test_automation',
      domain: 'automation',
      source: null,
      context_id: '01CTXRUN',
      context_event_type: 'automation_triggered',
      context_source: null
    }
  ];
  const result = await logbook();
  assert.equal(result.exitCode, 0, result.stderr);
  const [entry] = result.json() as { cause?: Record<string, unknown> }[];
  assert.ok(!('source' in (entry as Record<string, unknown>)));
  assert.ok(!('source' in (entry?.cause ?? {})));
  assert.equal(entry?.cause?.['event'], 'automation_triggered');
});

test('an empty window prints []', async () => {
  const { logbook } = await setup();
  assert.deepEqual((await logbook()).json(), []);
});

test('--since/--until send the window as UTC, durations relative to now', async () => {
  const { logbook, ha } = await setup();
  await logbook('--since', '2h', '--until', '1h');
  const sent = ha.sent.find((message) => message['type'] === 'logbook/get_events');
  assert.deepEqual(sent, {
    type: 'logbook/get_events',
    start_time: '2026-01-01T07:00:00.000Z',
    end_time: '2026-01-01T08:00:00.000Z',
    id: sent?.['id']
  });
  await logbook('--since', '2026-01-01T05:00:00Z', '--until', '2026-01-01T10:00:00Z');
  const absolute = ha.sent.filter((message) => message['type'] === 'logbook/get_events').at(-1);
  assert.deepEqual(absolute, {
    type: 'logbook/get_events',
    start_time: '2026-01-01T05:00:00.000Z',
    end_time: '2026-01-01T10:00:00.000Z',
    id: absolute?.['id']
  });
});

test('invalid, future or reversed windows are a usage_error without connecting', async () => {
  const { logbook, ha } = await setup();
  await Promise.all(
    [
      ['--since', 'yesterday'],
      ['--since', '1h', '--until', '2h'],
      ['--since', '2027-01-01'],
      ['--since', '2026-02-31'],
      ['--until', 'bogus']
    ].map(async (args) => {
      const result = await logbook(...args);
      assert.equal(result.stdout, '', args.join(' '));
      assert.match(result.stderr, /^usage_error/, args.join(' '));
    })
  );
  assert.deepEqual(ha.urls, []);
});

test('--entity and --device filter; unknown targets fail before querying', async () => {
  const { logbook, ha } = await setup();
  await logbook(
    '--entity',
    'light.kitchen',
    '--entity',
    'sensor.hall_temp',
    '--device',
    'dev-kitchen'
  );
  const sent = ha.sent.find((message) => message['type'] === 'logbook/get_events');
  assert.deepEqual(sent, {
    type: 'logbook/get_events',
    start_time: '2026-01-01T08:00:00.000Z',
    end_time: '2026-01-01T09:00:00.000Z',
    entity_ids: ['light.kitchen', 'sensor.hall_temp'],
    device_ids: ['dev-kitchen'],
    id: sent?.['id']
  });
  ha.sent.length = 0;
  const missing = await logbook('--entity', 'light.nope');
  assert.equal(missing.stdout, '');
  assert.equal(missing.stderr, 'not_found: entity "light.nope" does not exist\n');
  assert.equal(
    ha.sent.some((message) => message['type'] === 'logbook/get_events'),
    false
  );
  const device = await logbook('--device', 'dev-nope');
  assert.equal(device.stderr, 'not_found: device "dev-nope" does not exist\n');
});

test('--context limits entries to one HA event context', async () => {
  const { logbook, ha } = await setup();
  ha.results['logbook/get_events'] = [entries[1]];
  await logbook('--context', '01CTXHALL');
  const sent = ha.sent.find((message) => message['type'] === 'logbook/get_events');
  assert.equal(sent?.['context_id'], '01CTXHALL');
});

const third = { when: 1_767_261_300, entity_id: 'light.hall', state: 'on' };

test('--limit keeps the newest matching entries, oldest first, and applies with filters', async () => {
  const { logbook, ha } = await setup();
  ha.results['logbook/get_events'] = [entries[1], third, entries[0]];
  const limited = await logbook('--limit', '2');
  assert.equal(limited.exitCode, 0, limited.stderr);
  assert.deepEqual(
    (limited.json() as { entity?: string }[]).map((entry) => entry.entity),
    ['light.kitchen', 'light.hall']
  );
  const filtered = await logbook('--entity', 'light.kitchen', '--limit', '2');
  assert.equal(filtered.exitCode, 0, filtered.stderr);
  assert.deepEqual(
    (filtered.json() as { entity?: string }[]).map((entry) => entry.entity),
    ['light.kitchen', 'light.hall']
  );
  const sent = ha.sent.filter((message) => message['type'] === 'logbook/get_events').at(-1);
  assert.deepEqual(sent?.['entity_ids'], ['light.kitchen']);
});

test('--limit larger than the count returns all entries, and no --limit keeps all', async () => {
  const { logbook, ha } = await setup();
  ha.results['logbook/get_events'] = [entries[1], third, entries[0]];
  const capped = await logbook('--limit', '50');
  assert.equal(capped.exitCode, 0, capped.stderr);
  assert.equal((capped.json() as unknown[]).length, 3);
  const all = await logbook();
  assert.equal(all.exitCode, 0, all.stderr);
  assert.deepEqual(
    (all.json() as { entity?: string }[]).map((entry) => entry.entity),
    ['automation.hall_light', 'light.kitchen', 'light.hall']
  );
});

test('--limit rejects bad numbers without connecting', async () => {
  const { logbook, ha } = await setup();
  await Promise.all(
    ['0', '-1', '1.5', 'x', '9007199254740992'].map(async (n) => {
      const result = await logbook('--limit', n);
      assert.equal(result.stdout, '', n);
      assert.match(result.stderr, /usage_error.*limit/, n);
    })
  );
  assert.deepEqual(ha.urls, []);
});

test('secrets and password-helper states are redacted, including in causes', async () => {
  const { logbook, ha } = await setup();
  ha.results['get_states'] = [
    {
      entity_id: 'input_text.alarm',
      state: 'hunter2',
      attributes: { mode: 'password' },
      last_changed: '2026'
    },
    ...((fixtures['get_states'] as unknown[]) ?? [])
  ];
  ha.results['logbook/get_events'] = [
    {
      when: 1_767_261_100,
      message: 'alarm set to hunter2',
      entity_id: 'input_text.alarm',
      state: 'hunter2',
      context_state: 'hunter2',
      context_entity_id: 'input_text.alarm'
    }
  ];
  const result = (await logbook()).json() as {
    state: string;
    message: string;
    cause: { state: string };
  }[];
  assert.deepEqual(result[0]?.state, 'REDACTED');
  assert.deepEqual(result[0]?.cause.state, 'REDACTED');
  assert.deepEqual(result[0]?.message, 'alarm set to REDACTED');
});

test('a states read failure aborts before the logbook is queried', async () => {
  const { logbook, ha } = await setup();
  ha.failures['get_states'] = 'broken';
  const result = await logbook();
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^ha_error: get_states failed/);
  assert.equal(
    ha.sent.some((message) => message['type'] === 'logbook/get_events'),
    false
  );
});

test('a missing reply to the logbook query fails with timeout and a hint', async () => {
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
      send: (data) => void (data.includes('logbook/get_events') || socket.send(data))
    };
  };
  const result = await hactl(['logbook'], { home, keychain, ha: silent, now });
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^timeout: /);
  assert.match(result.stderr, /hint: Narrow the window/);
});
