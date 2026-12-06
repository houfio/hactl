import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActiveContext } from '../src/active.ts';
import type { ContextDefinition } from '../src/contexts.ts';
import { HaError, TimeoutError, UnauthorizedError, UnreachableError } from '../src/errors.ts';
import { Secret } from '../src/secret.ts';
import { openHa } from '../src/ws.ts';
import { FakeHa } from './helpers.ts';

const token = new Secret('abc.def.ghi');
const context = (url = 'https://ha.example/'): ContextDefinition => ({
  name: 'home-b',
  url,
  install: { type: 'haos' }
});
const active = (url?: string, source: ActiveContext['source'] = 'keychain'): ActiveContext => ({
  context: context(url),
  token,
  source
});

test('connects to /api/websocket on ws or wss, keeping a base path', async () => {
  const ha = new FakeHa();
  (await openHa(ha.connect, active())).close();
  (await openHa(ha.connect, active('http://proxy.local/ha'))).close();
  (await openHa(ha.connect, active('HTTPS://PROXY.LOCAL/Ha/'))).close();
  assert.deepEqual(ha.urls, [
    'wss://ha.example/api/websocket',
    'ws://proxy.local/ha/api/websocket',
    'wss://proxy.local/Ha/api/websocket'
  ]);
});

test('the token is sent only in the auth message', async () => {
  const ha = new FakeHa();
  ha.results['get_states'] = [];
  const session = await openHa(ha.connect, active());
  await session.send('get_states');
  session.close();
  assert.deepEqual(ha.sent[0], { type: 'auth', access_token: 'abc.def.ghi' });
  assert.equal(JSON.stringify(ha.sent.slice(1)).includes('abc.def.ghi'), false);
  assert.equal(ha.urls.join().includes('abc.def.ghi'), false);
  assert.equal(ha.closes, 1);
});

test('parallel commands get their own results, matched by id', async () => {
  const ha = new FakeHa();
  ha.results['a'] = 1;
  ha.results['b'] = 2;
  const session = await openHa(ha.connect, active());
  assert.deepEqual(await Promise.all([session.send('a'), session.send('b')]), [1, 2]);
  session.close();
  assert.deepEqual(
    ha.sent.slice(1).map((message) => message['id']),
    [1, 2]
  );
});

test('a refused connection fails with unreachable naming the URL', async () => {
  const ha = new FakeHa();
  ha.mode = 'refuse';
  await assert.rejects(openHa(ha.connect, active()), (error: unknown) => {
    assert.ok(error instanceof UnreachableError);
    assert.match(error.message, /wss:\/\/ha\.example\/api\/websocket.*ECONNREFUSED/);
    return true;
  });
});

test('no answer within the timeout fails with unreachable', async () => {
  const ha = new FakeHa();
  ha.mode = 'silent';
  await assert.rejects(openHa(ha.connect, active(), 20), (error: unknown) => {
    assert.ok(error instanceof UnreachableError);
    assert.match(error.message, /no answer within/);
    return true;
  });
});

test('a service call without an answer fails with timeout', async () => {
  const ha = new FakeHa();
  const connect: typeof ha.connect = (url, events) => {
    const socket = ha.connect(url, events);
    return {
      ...socket,
      send: (data) => void (data.includes('call_service') || socket.send(data))
    };
  };
  const session = await openHa(connect, active(), 20);
  await assert.rejects(session.send('call_service'), TimeoutError);
});

test('a template without an answer fails with timeout', async () => {
  const ha = new FakeHa();
  const connect: typeof ha.connect = (url, events) => {
    const socket = ha.connect(url, events);
    return {
      ...socket,
      send: (data) => void (data.includes('render_template') || socket.send(data))
    };
  };
  const session = await openHa(connect, active(), 20);
  await assert.rejects(session.send('render_template'), TimeoutError);
});

for (const command of [
  'trace/list',
  'trace/get',
  'trace/contexts',
  'logbook/get_events',
  'history/history_during_period'
]) {
  test(`a missing reply to ${command} fails with timeout`, async () => {
    const ha = new FakeHa();
    const connect: typeof ha.connect = (url, events) => {
      const socket = ha.connect(url, events);
      return {
        ...socket,
        send: (data) => void (data.includes(command) || socket.send(data))
      };
    };
    const session = await openHa(connect, active(), 20);
    await assert.rejects(session.send(command), TimeoutError);
  });
}

test('a missing reply to another command fails with unreachable', async () => {
  const ha = new FakeHa();
  const connect: typeof ha.connect = (url, events) => {
    const socket = ha.connect(url, events);
    return {
      ...socket,
      send: (data) => void (data.includes('get_states') || socket.send(data))
    };
  };
  const session = await openHa(connect, active(), 20);
  await assert.rejects(session.send('get_states'), UnreachableError);
});

test('a rejected token fails with unauthorized and a token-set hint', async () => {
  const ha = new FakeHa();
  ha.token = 'other';
  await assert.rejects(openHa(ha.connect, active()), (error: unknown) => {
    assert.ok(error instanceof UnauthorizedError);
    assert.match(error.hint ?? '', /hactl ctx token-set home-b/);
    return true;
  });
});

test('a rejected environment token fails with unauthorized and an HACTL_TOKEN hint', async () => {
  const ha = new FakeHa();
  ha.token = 'other';
  await assert.rejects(openHa(ha.connect, active(undefined, 'env')), (error: unknown) => {
    assert.ok(error instanceof UnauthorizedError);
    assert.match(error.hint ?? '', /HACTL_TOKEN/);
    assert.equal((error.hint ?? '').includes('token-set'), false);
    return true;
  });
});

test('success false fails with ha_error naming the command and the message', async () => {
  const ha = new FakeHa();
  ha.failures['config/area_registry/list'] = 'Unknown command';
  const session = await openHa(ha.connect, active());
  await assert.rejects(session.send('config/area_registry/list'), (error: unknown) => {
    assert.ok(error instanceof HaError);
    assert.match(error.message, /config\/area_registry\/list failed: Unknown command/);
    return true;
  });
});

test('a rejected command fails only itself, and the session stays usable', async () => {
  const ha = new FakeHa();
  ha.failures['x'] = 'no';
  ha.results['a'] = 1;
  const session = await openHa(ha.connect, active());
  await assert.rejects(session.send('x'), HaError);
  assert.equal(await session.send('a'), 1);
  const [failed, parallel] = await Promise.allSettled([session.send('x'), session.send('a')]);
  assert.equal(failed.status, 'rejected');
  assert.deepEqual(parallel, { status: 'fulfilled', value: 1 });
  session.close();
});

test('a message that is not HA JSON fails with ha_error', async () => {
  const ha = new FakeHa();
  ha.mode = 'garbage';
  await assert.rejects(openHa(ha.connect, active()), HaError);
});

for (const [payload, description] of [
  [{ type: 'result', success: true, result: [] }, /Home Assistant$/],
  [{ id: 1, type: 'result', success: 'true' }, /Home Assistant for get_states$/],
  [{ type: 'pong' }, /Home Assistant$/]
] as const) {
  test(`malformed ${payload.type} ${JSON.stringify(payload)} fails as ha_error`, async () => {
    const ha = new FakeHa();
    const connect: typeof ha.connect = (url, events) => {
      const socket = ha.connect(url, events);
      return {
        ...socket,
        send(data) {
          if (data.includes('get_states')) {
            queueMicrotask(() => events.received(JSON.stringify(payload)));
          } else {
            socket.send(data);
          }
        }
      };
    };
    const session = await openHa(connect, active(), 100);
    await assert.rejects(session.send('get_states'), (error: unknown) => {
      assert.ok(error instanceof HaError);
      assert.match(error.message, description);
      return true;
    });
  });
}

test('parameters are sent with the command, and events reach the subscriber', async () => {
  const ha = new FakeHa();
  ha.results['call_service'] = null;
  const session = await openHa(ha.connect, active());
  const events: unknown[] = [];
  await session.subscribe('state_changed', (event) => events.push(event));
  await session.send('call_service', { domain: 'light' });
  ha.emit({ n: 1 });
  session.close();
  assert.deepEqual(events, [{ n: 1 }]);
  assert.deepEqual(ha.sent.slice(1), [
    { event_type: 'state_changed', id: 1, type: 'subscribe_events' },
    { domain: 'light', id: 2, type: 'call_service' }
  ]);
});

test('a connection dropped while waiting fails with unreachable', async () => {
  const ha = new FakeHa();
  const session = await openHa(ha.connect, active());
  const waiting = session.wait(60_000);
  ha.drop();
  await assert.rejects(waiting, UnreachableError);
});

test("a rejected command keeps HA's code and translation key", async () => {
  const ha = new FakeHa();
  ha.failures['x'] = { code: 'not_found', message: 'no', translation_key: 'service_not_found' };
  const session = await openHa(ha.connect, active());
  await assert.rejects(session.send('x'), {
    haCode: 'not_found',
    translationKey: 'service_not_found'
  });
});

test('a streaming command gets its events, and a normal close is unreachable', async () => {
  const ha = new FakeHa();
  ha.logs = ['a'];
  const session = await openHa(ha.connect, active());
  const events: unknown[] = [];
  await session.stream('system_log/subscribe_raw', {}, (event) => events.push(event));
  const lost = session.lost();
  ha.emit(['b']);
  ha.drop();
  await assert.rejects(lost, UnreachableError);
  assert.deepEqual(events, [['a'], ['b']]);
});

test('keep-alive fails the session when a pong is missing', async () => {
  const ha = new FakeHa();
  const session = await openHa(ha.connect, active(), 20);
  session.keepAlive(5);
  await session.wait(40);
  assert.ok(ha.sent.filter((message) => message['type'] === 'ping').length > 1);
  ha.pong = false;
  await assert.rejects(session.lost(), /no answer to ping/);
});

test("HA's error message is redacted", async () => {
  const ha = new FakeHa();
  ha.failures['x'] = `bad https://u:p@host/ and ${token.reveal()}`;
  const session = await openHa(ha.connect, active());
  await assert.rejects(session.send('x'), /x failed: bad https:\/\/REDACTED@host\/ and REDACTED$/);
});
