import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { FakeHa, FakeKeychain, hactl, tempDir } from './helpers.ts';

interface Outcome {
  readonly restarted?: boolean;
  readonly seconds?: number;
  readonly version?: string;
}

/** A home whose active context `home` has a token the fake HA accepts and a RUNNING get_config. */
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
  ha.results['get_config'] = { version: '2026.12.0', state: 'RUNNING' };
  const restart = (...args: string[]) => hactl(['restart', ...args], { home, keychain, ha });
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

test('restart reports after a call answer too', async () => {
  const { restart, ha } = await setup();
  ha.results['call_service'] = { context: { id: 'call' } };
  dropAtCall(ha, 5);
  const result = await restart();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((result.json() as Outcome).restarted, true);
});

test('restart keeps polling while HA reports STARTING', async () => {
  const { restart, ha } = await setup();
  const states = ['STARTING', 'RUNNING'];
  ha.onCommand = (command) => {
    if (command === 'call_service') {
      ha.drop();
    }
    if (command === 'get_config') {
      ha.results['get_config'] = { version: '2026.12.0', state: states.shift() ?? 'RUNNING' };
    }
  };
  const result = await restart();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((result.json() as Outcome).restarted, true);
  assert.equal(ha.urls.length, 3);
});

test('a RUNNING without a prior disconnect does not count', async () => {
  const { restart, ha } = await setup();
  ha.results['call_service'] = { context: { id: 'call' } };
  const result = await restart('--timeout', '0.1');
  assert.match(result.stderr, /^timeout: /);
  assert.match(result.stderr, /never closed/);
  assert.equal(result.stdout, '');
  assert.equal(ha.urls.length, 1);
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

test('the timeout names the last observed state', async () => {
  const { restart, ha } = await setup();
  dropAtCall(ha);
  const connects = refusePolls(ha);
  const unreachable = await restart('--timeout', '0.1');
  assert.match(unreachable.stderr, /last: unreachable/);
  assert.match(unreachable.stderr, /hactl logs/);
  assert.ok(connects() >= 2);

  const second = await setup();
  dropAtCall(second.ha);
  second.ha.results['get_config'] = { version: '2026.12.0', state: 'STARTING' };
  const starting = await second.restart('--timeout', '0.2');
  assert.match(starting.stderr, /last: STARTING/);
  assert.equal(starting.stdout, '');
});

test('invalid flags fail usage_error before connecting', async () => {
  const { restart, ha } = await setup();
  for (const args of [['--timeout', 'soon'], ['--timeout', '0'], ['--timeout', '-3'], ['now']]) {
    // eslint-disable-next-line no-await-in-loop -- Each case is checked on its own.
    const result = await restart(...args);
    assert.match(result.stderr, /^usage_error: /, args.join(' '));
    assert.equal(result.stdout, '');
  }
  assert.equal(ha.urls.length, 0);
});
