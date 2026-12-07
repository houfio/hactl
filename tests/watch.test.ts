import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { FakeHa, FakeKeychain, haFixtures, hactl, tempDir } from './helpers.ts';

const TIME = '2026-12-02T10:00:00.000000+00:00';

const stateBody = (
  entity: string,
  state: string | null,
  attributes: Readonly<Record<string, unknown>> = {}
) =>
  state === null
    ? null
    : { entity_id: entity, state, attributes, last_changed: TIME, last_updated: TIME };

const change = (
  entity: string,
  state: string | null,
  from: string | null = 'off',
  attributes?: Readonly<Record<string, unknown>>,
  before?: Readonly<Record<string, unknown>>
) => ({
  event_type: 'state_changed',
  data: {
    entity_id: entity,
    old_state: stateBody(entity, from, before ?? {}),
    new_state: stateBody(entity, state, attributes ?? {})
  },
  time_fired: TIME,
  origin: 'LOCAL',
  context: { id: 'ctx-change', parent_id: 'ctx-parent', user_id: 'u1' }
});

const password = (state: string) => ({
  entity_id: 'input_text.alarm',
  state,
  attributes: { mode: 'password', friendly_name: 'Alarm' },
  last_changed: TIME,
  context: { id: 'ctx-set' }
});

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
  ha.results = { ...(await haFixtures()), extract_from_target: { referenced_entities: [] } };
  const watch = (...args: string[]) => hactl(['watch', ...args], { home, keychain, ha });
  const lines = (result: { stdout: string }) =>
    result.stdout
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  /** Emits `events` once the subscription is in place. */
  const afterSubscribe = (...events: unknown[]) => {
    ha.onCommand = (command) => {
      if (command === 'subscribe_events') {
        setTimeout(() => events.forEach((event) => ha.emit(event)), 0);
      }
    };
  };
  return { watch, ha, keychain, home, lines, afterSubscribe };
}

test('a state change line holds the changed attributes, context and parentContext', async () => {
  const { watch, lines, afterSubscribe } = await setup();
  afterSubscribe(
    change(
      'light.kitchen',
      'on',
      'off',
      { brightness: 200, friendly_name: 'Kitchen ceiling' },
      { brightness: 180, friendly_name: 'Kitchen ceiling', last_dimmed: 'x' }
    )
  );
  const result = await watch('--entity', 'light.kitchen', '--count', '1');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(lines(result), [
    {
      time: TIME,
      id: 'light.kitchen',
      from: 'off',
      state: 'on',
      attributes: { brightness: 200, last_dimmed: null },
      context: 'ctx-change',
      parentContext: 'ctx-parent'
    }
  ]);
});

test('fields without values are omitted', async () => {
  const { watch, lines, afterSubscribe } = await setup();
  afterSubscribe(
    change('light.kitchen', 'on', null),
    { event_type: 'state_changed', context: { id: 'x' } },
    change('light.kitchen', 'on', 'on')
  );
  const result = await watch('--entity', 'light.kitchen', '--count', '2');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(lines(result), [
    {
      time: TIME,
      id: 'light.kitchen',
      state: 'on',
      context: 'ctx-change',
      parentContext: 'ctx-parent'
    },
    {
      time: TIME,
      id: 'light.kitchen',
      from: 'on',
      state: 'on',
      context: 'ctx-change',
      parentContext: 'ctx-parent'
    }
  ]);
});

test('a removed entity omits its state', async () => {
  const { watch, lines, afterSubscribe } = await setup();
  afterSubscribe(change('light.kitchen', null, 'on'));
  const result = await watch('--entity', 'light.kitchen', '--count', '1');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(lines(result)[0]?.['from'], 'on');
  assert.equal('state' in (lines(result)[0] ?? {}), false);
});

test('target filters narrow the stream to covered entities', async () => {
  const { watch, ha, lines, afterSubscribe } = await setup();
  ha.results['extract_from_target'] = { referenced_entities: ['light.kitchen'] };
  afterSubscribe(change('light.kitchen', 'off'), change('sensor.hall_temp', '20'));
  // Each watch call gets the same two events on its own connection.
  const byEntity = await watch('--entity', 'light.kitchen', '--count', '1');
  assert.equal(byEntity.exitCode, 0, byEntity.stderr);
  const byArea = await watch('--area', 'kitchen', '--count', '1');
  assert.equal(byArea.exitCode, 0, byArea.stderr);
  const byDomain = await watch('--domain', 'light', '--count', '1');
  assert.equal(byDomain.exitCode, 0, byDomain.stderr);
  for (const result of [byEntity, byArea, byDomain]) {
    assert.deepEqual(
      lines(result).map((line) => line['id']),
      ['light.kitchen']
    );
  }
});

test('an unknown entity, area or domain fails not_found before subscribing', async () => {
  const { watch, ha } = await setup();
  const cases: [string, string][] = [
    ['--entity', 'light.nope'],
    ['--area', 'nope'],
    ['--domain', 'nope'],
    ['--device', 'nope'],
    ['--floor', 'nope'],
    ['--label', 'nope']
  ];
  const results = await Promise.all(cases.map(async ([flag, id]) => watch(flag, id)));
  for (const [index, result] of results.entries()) {
    const [flag, id] = cases[index] as [string, string];
    const kind = flag.slice(2);
    assert.equal(result.exitCode, 1, `${flag} ${id}`);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, new RegExp(`not_found: ${kind} "${id}"`), `${flag} ${id}`);
  }
  assert.equal(
    ha.sent.find((message) => message['type'] === 'subscribe_events'),
    undefined
  );
});

test('--event prints the event line with its data', async () => {
  const { watch, lines, afterSubscribe } = await setup();
  afterSubscribe({
    event_type: 'automation_triggered',
    data: { name: 'Hall light', entity_id: 'automation.hall_light' },
    time_fired: TIME,
    context: { id: 'ctx-auto', parent_id: null }
  });
  const result = await watch('--event', 'automation_triggered', '--count', '1');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(lines(result), [
    {
      time: TIME,
      event: 'automation_triggered',
      data: { name: 'Hall light', entity_id: 'automation.hall_light' },
      context: 'ctx-auto'
    }
  ]);
});

test('a refused event subscription names the admin token requirement', async () => {
  const { watch, ha } = await setup();
  ha.failures['subscribe_events'] = { code: 'unauthorized', message: 'Unauthorized' };
  const result = await watch('--event', 'automation_triggered', '--count', '1');
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^ha_error: /);
  assert.match(result.stderr, /admin/);
  assert.match(result.stderr, /\nhint: /);
});

test('--event hides state objects inside the event data', async () => {
  const { watch, ha, lines, afterSubscribe } = await setup();
  ha.results['get_states'] = [password('hunter2')];
  afterSubscribe({
    event_type: 'state_changed',
    data: {
      entity_id: 'input_text.alarm',
      old_state: {
        entity_id: 'input_text.alarm',
        state: 'older-secret',
        attributes: { mode: 'password' }
      },
      new_state: {
        entity_id: 'input_text.alarm',
        state: 'brand-new-secret',
        attributes: { mode: 'password' }
      }
    },
    time_fired: TIME,
    context: { id: 'e1' }
  });
  const result = await watch('--event', 'state_changed', '--count', '1');
  assert.equal(result.exitCode, 0, result.stderr);
  const data = lines(result)[0]?.['data'] as Record<string, Record<string, unknown>>;
  assert.equal(data['new_state']?.['state'], 'REDACTED');
  assert.match(result.stdout, /REDACTED/);
  assert.doesNotMatch(result.stdout, /brand-new-secret/);
  assert.doesNotMatch(result.stdout, /older-secret/);
});

test('target filters or --until combined with --event fail usage_error without connecting', async () => {
  const { watch, ha } = await setup();
  const cases = [
    ['--event', 'call_service', '--area', 'kitchen'],
    ['--event', 'call_service', '--until', 'on']
  ];
  const results = await Promise.all(cases.map(async (args) => watch(...args)));
  for (const [index, result] of results.entries()) {
    assert.match(result.stderr, /usage_error/, cases[index]?.join(' '));
    assert.equal(result.stdout, '');
  }
  assert.equal(ha.urls.length, 0);
});

test('--until needs a target filter and --timeout a duration', async () => {
  const { watch, ha } = await setup();
  const cases = [
    ['--until', 'on'],
    ['--entity', 'light.kitchen', '--timeout', 'ten'],
    ['--entity', 'light.kitchen', '--timeout', '0s'],
    ['--entity', 'light.kitchen', '--count', '0']
  ];
  const results = await Promise.all(cases.map(async (args) => watch(...args)));
  for (const [index, result] of results.entries()) {
    assert.match(result.stderr, /usage_error/, cases[index]?.join(' '));
    assert.equal(result.stdout, '');
  }
  assert.equal(ha.urls.length, 0);
});

test('a states read failure precedes target registry reads and subscription', async () => {
  const { watch, ha } = await setup();
  ha.failures['get_states'] = 'cannot read states';
  const result = await watch('--device', 'any-device');
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^ha_error: get_states failed/);
  assert.deepEqual(
    ha.sent.map((message) => message['type']),
    ['auth', 'get_states']
  );
});

test('--count ends the stream after that many lines', async () => {
  const { watch, lines, afterSubscribe } = await setup();
  afterSubscribe(
    change('light.kitchen', 'on'),
    change('light.kitchen', 'off', 'on'),
    change('light.kitchen', 'on')
  );
  const result = await watch('--count', '2');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(lines(result).length, 2);
});

test('a malformed event prints nothing and does not count', async () => {
  const { watch, lines, afterSubscribe } = await setup();
  afterSubscribe({ unexpected: true }, change('light.kitchen', 'on'));
  const result = await watch('--count', '1');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(lines(result).length, 1);
  assert.equal(lines(result)[0]?.['id'], 'light.kitchen');
});

test('--timeout alone exits 0 when it expires', async () => {
  const { watch } = await setup();
  const result = await watch('--entity', 'light.kitchen', '--timeout', '1s');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '');
});

test('--until already satisfied prints the initial state line and exits', async () => {
  const { watch, lines } = await setup();
  const result = await watch('--entity', 'light.kitchen', '--until', 'on', '--timeout', '5s');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(lines(result), [
    {
      time: '2026-12-01T14:02:11.000000+00:00',
      id: 'light.kitchen',
      state: 'on',
      context: '01J'
    }
  ]);
});

test('an event buffered during the state check still reaches --until', async () => {
  const { watch, ha, lines } = await setup();
  let subscribed = false;
  ha.onCommand = (command) => {
    if (command === 'subscribe_events') {
      subscribed = true;
    }
    if (command === 'get_states' && subscribed) {
      ha.emit(change('light.kitchen', 'off', 'on'));
    }
  };
  const result = await watch('--entity', 'light.kitchen', '--until', 'off', '--timeout', '5s');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(lines(result), [
    {
      time: TIME,
      id: 'light.kitchen',
      from: 'on',
      state: 'off',
      context: 'ctx-change',
      parentContext: 'ctx-parent'
    }
  ]);
});

test('--until fails with timeout when the state never arrives', async () => {
  const { watch } = await setup();
  const result = await watch('--entity', 'light.kitchen', '--until', 'off', '--timeout', '1s');
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /timeout: "off" was not reached within 1s/);
  assert.match(
    result.stderr,
    /hint: Check the target with `hactl get entities` or try a longer --timeout\./
  );
});

test('--until matches the redacted state, initially and for events', async () => {
  const { watch, ha, lines } = await setup();
  ha.results['get_states'] = [password('hunter2')];
  const initial = await watch('--entity', 'input_text.alarm', '--until', 'REDACTED');
  assert.equal(initial.exitCode, 0, initial.stderr);
  assert.deepEqual(lines(initial), [
    { time: TIME, id: 'input_text.alarm', state: 'REDACTED', context: 'ctx-set' }
  ]);
  ha.results['get_states'] = [password('')];
  const ha2 = ha;
  ha2.onCommand = (command) => {
    if (command === 'subscribe_events') {
      setTimeout(
        () =>
          ha2.emit(
            change('input_text.alarm', 'hunter2', '', {
              mode: 'password',
              friendly_name: 'Alarm'
            })
          ),
        0
      );
    }
  };
  const streamed = await watch('--entity', 'input_text.alarm', '--until', 'REDACTED');
  assert.equal(streamed.exitCode, 0, streamed.stderr);
  assert.equal(lines(streamed)[0]?.['state'], 'REDACTED');
  assert.equal(lines(streamed)[0]?.['from'], '');
});

test('--until uses URL redaction in the initial and event checks', async () => {
  const key = 'https://example.test/?token=sample';
  const redacted = 'https://example.test/?token=REDACTED';
  const initial = await setup();
  initial.ha.results['get_states'] = [stateBody('light.kitchen', key)];
  const flags = ['--entity', 'light.kitchen', '--until', redacted, '--timeout', '1s'];
  const result = await initial.watch(...flags);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(initial.lines(result)[0]?.['state'], redacted);

  const live = await setup();
  live.afterSubscribe(change('light.kitchen', key));
  const streamed = await live.watch(...flags);
  assert.equal(streamed.exitCode, 0, streamed.stderr);
  assert.equal(live.lines(streamed)[0]?.['state'], redacted);
});

test('the first of --count and --until ends the stream', async () => {
  const { watch, lines, afterSubscribe } = await setup();
  afterSubscribe(change('light.kitchen', 'dimmed', 'off'), change('light.kitchen', 'paused'));
  const counted = await watch('--entity', 'light.kitchen', '--count', '1', '--until', 'paused');
  assert.equal(counted.exitCode, 0, counted.stderr);
  assert.equal(lines(counted).length, 1);
  assert.equal(lines(counted)[0]?.['state'], 'dimmed');
  afterSubscribe(change('light.kitchen', 'off', 'on'), change('light.kitchen', 'dimmed'));
  const reached = await watch('--entity', 'light.kitchen', '--count', '3', '--until', 'off');
  assert.equal(reached.exitCode, 0, reached.stderr);
  assert.equal(lines(reached).length, 1);
  assert.equal(lines(reached)[0]?.['state'], 'off');
});

test('a dropped connection fails unreachable and keeps the printed lines', async () => {
  const { watch, ha, lines } = await setup();
  ha.onCommand = (command) => {
    if (command === 'subscribe_events') {
      setTimeout(() => {
        ha.emit(change('light.kitchen', 'on'));
        setTimeout(() => ha.drop(), 0);
      }, 0);
    }
  };
  const result = await watch('--entity', 'light.kitchen');
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /unreachable: .*connection reset/);
  assert.equal(lines(result).length, 1);
  assert.equal(lines(result)[0]?.['id'], 'light.kitchen');
});

test('a closed pipe and an interrupt both exit 0', async () => {
  const { ha, keychain, home } = await setup();
  const piped = await hactl(['watch', '--entity', 'light.kitchen'], {
    home,
    keychain,
    ha,
    stdoutClosed: () =>
      new Promise<void>((resolve) => {
        ha.onCommand = (command) => {
          if (command === 'subscribe_events') {
            setTimeout(() => resolve(), 0);
          }
        };
      })
  });
  assert.equal(piped.exitCode, 0, piped.stderr);
  assert.equal(piped.stderr, '');
  const ha2 = new FakeHa();
  ha2.results = { ...(await haFixtures()), extract_from_target: { referenced_entities: [] } };
  let interrupt!: () => void;
  ha2.onCommand = (command) => {
    if (command === 'subscribe_events') {
      setTimeout(() => interrupt(), 0);
    }
  };
  const interrupted = await hactl(['watch', '--entity', 'light.kitchen'], {
    home,
    keychain,
    ha: ha2,
    onInterrupt: (listener) => {
      interrupt = listener;
      return () => undefined;
    }
  });
  assert.equal(interrupted.exitCode, 0, interrupted.stderr);
  assert.equal(interrupted.stderr, '');
});
