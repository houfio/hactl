import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FakeHa } from './fake-ha.ts';
import { setup as baseSetup, speedUp } from './helpers.ts';

interface Outcome {
  readonly restarted?: boolean;
  readonly seconds?: number;
  readonly version?: string;
}

async function setup() {
  const { ha, run } = await baseSetup();
  ha.results['get_config'] = { version: '2026.12.0', state: 'RUNNING' };
  const restart = (...args: string[]) => run(['restart', ...args]);
  return { restart, ha };
}

/** Drops the restart session after the call, without answering it — like HA's shutdown. */
const dropAtCall = (ha: FakeHa, ms = 0) => {
  ha.onCommand = (command) => {
    if (command === 'call_service' && ms === 0) {
      ha.drop();
    } else if (command === 'call_service') {
      setTimeout(() => ha.drop(), ms);
    }
  };
};

/** Refuses every connection after the first, like HA that stays down. */
function refusePolls(ha: FakeHa): () => number {
  const base = ha.connect;
  let connects = 0;
  ha.connect = (url, events) => {
    connects += 1;
    if (connects === 1) {
      return base(url, events);
    }
    void Promise.resolve().then(() => events.closed('connect ECONNREFUSED'));
    return { send: () => undefined, close: () => undefined };
  };
  return () => connects;
}

test('restart waits for the connection to drop, then polls until RUNNING', async () => {
  const { restart, ha } = await setup();
  dropAtCall(ha);
  const result = await restart();
  assert.equal(result.exitCode, 0, result.stderr);
  const out = result.json() as Outcome;
  assert.equal(out.restarted, true);
  assert.equal(out.version, '2026.12.0');
  assert.equal(typeof out.seconds, 'number');
  const call = ha.sent.find((message) => message['type'] === 'call_service');
  assert.equal(call?.['domain'], 'homeassistant');
  assert.equal(call?.['service'], 'restart');
  assert.equal(ha.urls.length, 2);
});

test("a refused call fails ha_error with HA's message and does not wait", async () => {
  const { restart, ha } = await setup();
  ha.failures['call_service'] = {
    code: 'home_assistant_error',
    message: 'The system cannot restart because the configuration is not valid'
  };
  const result = await restart();
  assert.match(
    result.stderr,
    /^ha_error: call_service failed: The system cannot restart because the configuration is not valid/
  );
  assert.equal(result.stdout, '');
  assert.equal(ha.urls.length, 1);
});

test('the timeout names the last observed state', async (t) => {
  speedUp(t);
  const { restart, ha } = await setup();
  dropAtCall(ha);
  const connects = refusePolls(ha);
  const unreachable = await restart('--timeout', '1s');
  assert.match(unreachable.stderr, /last: unreachable/);
  assert.match(unreachable.stderr, /hactl logs/);
  assert.ok(connects() >= 2);

  const second = await setup();
  dropAtCall(second.ha);
  second.ha.results['get_config'] = { version: '2026.12.0', state: 'STARTING' };
  const starting = await second.restart('--timeout', '1s');
  assert.match(starting.stderr, /last: STARTING/);
  assert.equal(starting.stdout, '');
});

test('a token rejected after the restart stops the wait at once', async () => {
  const { restart, ha } = await setup();
  ha.onCommand = (command) => {
    if (command !== 'call_service') return;
    ha.token = 'replaced';
    ha.drop();
  };
  const result = await restart('--timeout', '3s');
  assert.match(
    result.stderr,
    /^unauthorized: the restart call was sent, but .*rejected.*\nhint: .*login home --token/
  );
  assert.equal(result.stdout, '');
  assert.equal(ha.urls.length, 2);
});

test('invalid flags fail usage_error before connecting', async () => {
  const { restart, ha } = await setup();
  for (const args of [
    ['--timeout', '60'],
    ['--timeout', '0s'],
    ['--timeout', '1.5m'],
    ['--timeout', 'soon'],
    ['--timeout', '0'],
    ['--timeout', '-3'],
    ['now']
  ]) {
    // eslint-disable-next-line no-await-in-loop -- Each case is checked on its own.
    const result = await restart(...args);
    assert.match(result.stderr, /^usage_error: /, args.join(' '));
    assert.equal(result.stdout, '');
  }
  assert.equal(ha.urls.length, 0);
});

test('restart accepts minute, second and long timer units', async () => {
  await Promise.all(
    ['1m', '60s', '99999999d'].map(async (duration) => {
      const { ha, restart } = await setup();
      dropAtCall(ha);
      const result = await restart('--timeout', duration);
      assert.equal(result.exitCode, 0, result.stderr);
    })
  );
});
