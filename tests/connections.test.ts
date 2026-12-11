import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createTcpServer, type AddressInfo, type Server } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import type { ActiveContext } from '../src/active.ts';
import type { ContextDefinition } from '../src/contexts.ts';
import {
  HaError,
  SshFailedError,
  SshNotConfiguredError,
  TimeoutError,
  UnauthorizedError,
  UnreachableError
} from '../src/errors.ts';
import { getConfig, getJson } from '../src/ha.ts';
import { Secret } from '../src/secret.ts';
import { connectWebSocket } from '../src/socket.ts';
import { createSshRunner, requireSshTarget, runRemote, shellQuote } from '../src/ssh.ts';
import { openHa } from '../src/ws.ts';
import {
  FakeFetch,
  FakeHa,
  FakeKeychain,
  FakeSsh,
  fakeTool,
  hactl,
  jsonResponse,
  tempDir
} from './helpers.ts';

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

test('missing replies fail with timeout for long-running commands and unreachable otherwise', async () => {
  const cases = [
    ['call_service', TimeoutError],
    ['render_template', TimeoutError],
    ['trace/list', TimeoutError],
    ['trace/get', TimeoutError],
    ['trace/contexts', TimeoutError],
    ['logbook/get_events', TimeoutError],
    ['history/history_during_period', TimeoutError],
    ['get_states', UnreachableError]
  ] as const;
  await Promise.all(
    cases.map(async ([command, expectedError]) => {
      const ha = new FakeHa();
      const connect: typeof ha.connect = (url, events) => {
        const socket = ha.connect(url, events);
        return {
          ...socket,
          send: (data) => void (data.includes(command) || socket.send(data))
        };
      };
      const session = await openHa(connect, active(), 20);
      await assert.rejects(session.send(command), expectedError, command);
    })
  );
});

test('an unanswered homeassistant.restart call times out naming `hactl restart`', async () => {
  const ha = new FakeHa();
  const connect: typeof ha.connect = (url, events) => {
    const socket = ha.connect(url, events);
    return {
      ...socket,
      send: (data) => void (data.includes('call_service') || socket.send(data))
    };
  };
  const session = await openHa(connect, active(), 20);
  await assert.rejects(
    session.send('call_service', { domain: 'homeassistant', service: 'restart' }),
    (error: unknown) => {
      assert.ok(error instanceof TimeoutError);
      assert.match(error.hint ?? '', /hactl restart/);
      return true;
    }
  );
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

const fixture: unknown = JSON.parse(
  await readFile(new URL('fixtures/api-config.json', import.meta.url), 'utf8')
);
test('the token is sent only in the Authorization header', async () => {
  const fake = new FakeFetch();
  fake.respond = () => jsonResponse(fixture);
  await getConfig(fake.fetch, active());
  const [request] = fake.requests;
  assert.ok(request !== undefined);
  assert.equal(request.url, 'https://ha.example/api/config');
  assert.equal(request.url.includes('abc.def.ghi'), false);
  assert.deepEqual(request.init?.headers, { Authorization: 'Bearer abc.def.ghi' });
  assert.equal(request.init?.redirect, 'error');
});

test('a trailing slash is dropped and a base path is kept', async () => {
  const fake = new FakeFetch();
  fake.respond = () => jsonResponse(fixture);
  await getConfig(fake.fetch, active('https://proxy.example/ha/'));
  assert.equal(fake.requests[0]?.url, 'https://proxy.example/ha/api/config');
});

for (const [failure, detail] of [
  [new Error('connection reset'), /connection reset/],
  [new DOMException('stream deadline', 'TimeoutError'), /no answer within 10 seconds/]
] as const) {
  test(`a response body that fails with ${failure.message} is unreachable`, async () => {
    const fake = new FakeFetch();
    fake.respond = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(failure);
          }
        })
      );
    await assert.rejects(getConfig(fake.fetch, active()), (error: unknown) => {
      assert.ok(error instanceof UnreachableError);
      assert.match(error.message, /ha\.example\/api\/config/);
      assert.match(error.message, detail);
      return true;
    });
  });
}

test('a response body timeout with onTimeout=timeout throws TimeoutError', async () => {
  const fake = new FakeFetch();
  fake.respond = () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new DOMException('stream deadline', 'TimeoutError'));
        }
      })
    );
  await assert.rejects(
    getJson(fake.fetch, active(), '/api/config/core/check_config', {
      method: 'POST',
      timeoutMs: 60_000,
      onTimeout: 'timeout'
    }),
    (error: unknown) => {
      assert.ok(error instanceof TimeoutError);
      assert.match(error.message, /check_config.*60 seconds/);
      return true;
    }
  );
});

const failures: readonly (readonly [string, () => Response, unknown, RegExp])[] = [
  [
    'a timeout',
    () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    },
    UnreachableError,
    /no answer within 10 seconds/
  ],
  [
    'a DNS error',
    () => {
      throw new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND ha.example') });
    },
    UnreachableError,
    /ENOTFOUND/
  ],
  [
    'a redirect',
    () => {
      throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
    },
    UnreachableError,
    /redirect/
  ],
  ['HTTP 401', () => new Response('', { status: 401 }), UnauthorizedError, /HTTP 401/],
  ['HTTP 500', () => new Response('', { status: 500 }), HaError, /\/api\/config.*500/],
  [
    'an HTML page',
    () => new Response('<html></html>'),
    HaError,
    /did not answer like Home Assistant/
  ],
  [
    'JSON without version',
    () => jsonResponse({ hello: 1 }),
    HaError,
    /did not answer like Home Assistant/
  ]
];

for (const [label, respond, ErrorClass, message] of failures) {
  test(`${label} fails with the right error`, async () => {
    const fake = new FakeFetch();
    fake.respond = respond;
    await assert.rejects(getConfig(fake.fetch, active()), (error: unknown) => {
      assert.ok(error instanceof (ErrorClass as typeof Error));
      assert.match(error.message, message);
      assert.equal(error.message.includes('abc.def.ghi'), false);
      return true;
    });
  });
}

test('the redirect hint names ctx set --url', async () => {
  const fake = new FakeFetch();
  fake.respond = () => {
    throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
  };
  await assert.rejects(getConfig(fake.fetch, active()), (error: unknown) => {
    assert.ok(error instanceof UnreachableError);
    assert.match(error.hint ?? '', /hactl ctx set home-b --url/);
    return true;
  });
});

test('an unreachable URL other than a redirect has no hint', async () => {
  const fake = new FakeFetch();
  await assert.rejects(getConfig(fake.fetch, active()), (error: unknown) => {
    assert.ok(error instanceof UnreachableError);
    assert.equal(error.hint, undefined);
    return true;
  });
});

test('the 401 hint names ctx token-set', async () => {
  const fake = new FakeFetch();
  fake.respond = () => new Response('', { status: 401 });
  await assert.rejects(getConfig(fake.fetch, active()), (error: unknown) => {
    assert.ok(error instanceof UnauthorizedError);
    assert.match(error.hint ?? '', /^Store a new token with `hactl ctx token-set home-b`/);
    return true;
  });
});

test('a rejected environment token gets an HACTL_TOKEN hint instead', async () => {
  const fake = new FakeFetch();
  fake.respond = () => new Response('', { status: 401 });
  await assert.rejects(getConfig(fake.fetch, active(undefined, 'env')), (error: unknown) => {
    assert.ok(error instanceof UnauthorizedError);
    assert.match(error.hint ?? '', /Set HACTL_TOKEN to a new long-lived access token/);
    assert.equal((error.hint ?? '').includes('token-set'), false);
    return true;
  });
});

test('a POST carries the token and the JSON body, and names its own timeout', async () => {
  const fake = new FakeFetch();
  fake.respond = () => jsonResponse({ result: 'valid' });
  await getJson(fake.fetch, active(), '/api/config/core/check_config', {
    method: 'POST',
    body: { a: 1 },
    timeoutMs: 60_000
  });
  const [request] = fake.requests;
  assert.equal(request?.init?.method, 'POST');
  assert.equal(request?.init?.body, '{"a":1}');
  assert.deepEqual(request?.init?.headers, {
    Authorization: 'Bearer abc.def.ghi',
    'content-type': 'application/json'
  });
  assert.equal(request?.url.includes('abc.def.ghi'), false);

  fake.respond = () => {
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  };
  await assert.rejects(
    getJson(fake.fetch, active(), '/api/config/core/check_config', {
      method: 'POST',
      timeoutMs: 60_000,
      onTimeout: 'timeout'
    }),
    (error: unknown) => {
      assert.ok(error instanceof TimeoutError);
      assert.match(error.message, /check_config.*60 seconds/);
      return true;
    }
  );
  await assert.rejects(
    getJson(fake.fetch, active(), '/api/config/core/check_config', { method: 'POST' }),
    (error: unknown) => {
      assert.ok(error instanceof UnreachableError);
      assert.match(error.message, /no answer within 10 seconds/);
      return true;
    }
  );
});

test('a POST refuses a redirect like a GET', async () => {
  const fake = new FakeFetch();
  fake.respond = () => {
    throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
  };
  await assert.rejects(
    getJson(fake.fetch, active(), '/api/config/core/check_config', { method: 'POST' }),
    (error: unknown) => {
      assert.ok(error instanceof UnreachableError);
      assert.match(error.message, /redirect/);
      assert.equal(error.message.includes('abc.def.ghi'), false);
      return true;
    }
  );
});

const listen = (server: Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))
  );

const reason = (url: string) =>
  new Promise<string>((closed) => {
    connectWebSocket(url, { received: () => undefined, closed });
  });

test('a refused connection reports the network error', async () => {
  const server = createTcpServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  assert.equal(
    await reason(`ws://127.0.0.1:${port}/api/websocket`),
    `connect ECONNREFUSED 127.0.0.1:${port}`
  );
});

test('a refused upgrade reports the HTTP status', async () => {
  const server = createServer((_request, response) => {
    response.statusCode = 502;
    response.end();
  });
  const port = await listen(server);
  try {
    assert.equal(await reason(`ws://127.0.0.1:${port}/api/websocket`), 'HTTP 502');
  } finally {
    server.close();
  }
});

test('shellQuote survives spaces and single quotes in a remote shell', async () => {
  const value = "/opt/my ha/it's config";
  const { stdout } = await promisify(execFile)('/bin/sh', ['-c', `printf %s ${shellQuote(value)}`]);
  assert.equal(stdout, value);
});

test('a context without ssh fails with ssh_not_configured', () => {
  assert.throws(
    () =>
      requireSshTarget({
        name: 'home-c',
        url: 'https://x',
        install: { type: 'docker', container: 'h' }
      }),
    (error: unknown) => {
      assert.ok(error instanceof SshNotConfiguredError);
      assert.match(error.hint ?? '', /hactl ctx set home-c --ssh <target>/);
      return true;
    }
  );
});

test('exit 255 with a host-key failure fails with ssh_failed and a host-key hint', async () => {
  const ssh = new FakeSsh();
  ssh.respond = () => ({ code: 255, stderr: 'Host key verification failed.\n' });
  await assert.rejects(runRemote(ssh.run, 'lex@server', 'true'), (error: unknown) => {
    assert.ok(error instanceof SshFailedError);
    assert.match(error.message, /lex@server.*Host key verification failed/);
    assert.match(
      error.hint ?? '',
      /^Verify the host key and accept it with `ssh lex@server` first/
    );
    return true;
  });
});

test('exit 255 for a login failure fails with ssh_failed and a key-login hint', async () => {
  const ssh = new FakeSsh();
  ssh.respond = () => ({
    code: 255,
    stderr: 'lex@server: Permission denied (publickey,password).\n'
  });
  await assert.rejects(runRemote(ssh.run, 'lex@server', 'true'), (error: unknown) => {
    assert.ok(error instanceof SshFailedError);
    assert.match(error.hint ?? '', /key-based login/);
    return true;
  });
});

test("other exit codes are the remote command's and come back to the caller", async () => {
  const ssh = new FakeSsh();
  ssh.respond = () => ({ code: 1, stderr: 'nope' });
  assert.deepEqual(await runRemote(ssh.run, 'lex@server', 'false'), {
    code: 1,
    stdout: Buffer.alloc(0),
    stderr: 'nope'
  });
});

test('a missing ssh binary fails with ssh_failed', async () => {
  const run = createSshRunner({ PATH: await tempDir() });
  await assert.rejects(run('lex@server', 'true'), (error: unknown) => {
    assert.ok(error instanceof SshFailedError);
    assert.match(error.message, /lex@server.*`ssh` was not found/);
    return true;
  });
});

test('ssh runs non-interactively with a connect timeout and -- before the target', async () => {
  const log = join(await tempDir(), 'args');
  const folder = await fakeTool(
    'ssh',
    `for a in "$@"; do printf '%s\\n' "$a" >> '${log}'; done\necho remote-out\nexit 3\n`
  );
  const result = await createSshRunner({ PATH: folder })('lex@server', "cat '/config/.HA_VERSION'");
  assert.deepEqual(result, { code: 3, stdout: Buffer.from('remote-out\n'), stderr: '' });
  assert.deepEqual((await readFile(log, 'utf8')).trimEnd().split('\n'), [
    '-o',
    'BatchMode=yes',
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'ConnectTimeout=10',
    '--',
    'lex@server',
    "cat '/config/.HA_VERSION'"
  ]);
});

test('a child process does not inherit HACTL_TOKEN', async () => {
  const log = join(await tempDir(), 'env');
  const folder = await fakeTool('ssh', `env > '${log}'\nexit 0\n`);
  await createSshRunner({ PATH: folder, HACTL_TOKEN: 'env-secret' })('lex@server', 'true');
  assert.equal((await readFile(log, 'utf8')).includes('HACTL_TOKEN'), false);
});

test("ssh's own error text reaches the caller", async () => {
  const ssh = async () => ({
    code: 255,
    stdout: Buffer.alloc(0),
    stderr: 'denied: wrong key\n'
  });
  await assert.rejects(runRemote(ssh, 'host', 'true'), /denied: wrong key/);
});

const verifyToken = 'synthetic-verify-credential';
const apiConfig = JSON.parse(
  await readFile(new URL('fixtures/api-config.json', import.meta.url), 'utf8')
) as { components: string[] };
const withoutHassio = {
  ...apiConfig,
  components: apiConfig.components.filter((c) => c !== 'hassio')
};

const contexts = [
  { name: 'home-a', url: 'https://a.example', install: { type: 'haos' }, ssh: 'root@a.example' },
  {
    name: 'home-b',
    url: 'https://b.example',
    install: { type: 'docker', container: 'ha' },
    ssh: 'lex@server'
  },
  { name: 'home-c', url: 'https://c.example', install: { type: 'haos' } }
];

async function verifySetup(options: { active?: string; config?: unknown } = {}) {
  const home = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'contexts.json'), JSON.stringify({ contexts }));
  if (options.active !== undefined) {
    await writeFile(join(folder, 'config.json'), JSON.stringify({ context: options.active }));
  }
  const keychain = new FakeKeychain();
  for (const ctx of contexts) {
    keychain.tokens.set(String(ctx['name']), verifyToken);
  }
  const fetch = new FakeFetch();
  fetch.respond = ({ url }) =>
    jsonResponse(options.config ?? (url.startsWith('https://b.') ? withoutHassio : apiConfig));
  const ssh = new FakeSsh();
  ssh.respond = (command) => (command.startsWith('docker inspect') ? { stdout: 'true\n' } : {});
  const ha = new FakeHa();
  ha.token = verifyToken;
  /** Runs verify, first selecting `name` when given. */
  const run = async (name?: string, args: string[] = []) => {
    if (name !== undefined) {
      await writeFile(join(folder, 'config.json'), JSON.stringify({ context: name }));
    }
    return hactl(['ctx', 'verify', ...args], { home, keychain, fetch, ssh, ha });
  };
  return { home, run, keychain, fetch, ssh, ha };
}

function assertFails(result: { exitCode: number; stdout: string; stderr: string }, code: string) {
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, new RegExp(`^${code}: `));
}

test('verify checks the active context', async () => {
  const { run, fetch } = await verifySetup({ active: 'home-c' });
  const result = await run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(fetch.requests[0]?.url, 'https://c.example/api/config');
});

test('verify prints the check results', async () => {
  const { run } = await verifySetup();
  const result = await run('home-c');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { http: true, websocket: true });
});

test('a missing token fails with token_missing before any request or SSH call', async () => {
  const { run, keychain, fetch, ssh } = await verifySetup();
  keychain.tokens.delete('home-b');
  assertFails(await run('home-b'), 'token_missing');
  assert.equal(fetch.requests.length, 0);
  assert.equal(ssh.calls.length, 0);
});

test('a rejected token fails with unauthorized and makes no SSH call', async () => {
  const { run, fetch, ssh } = await verifySetup();
  fetch.respond = () => new Response('', { status: 401 });
  const result = await run('home-b');
  assertFails(result, 'unauthorized');
  assert.match(result.stderr, /hactl ctx token-set home-b/);
  assert.equal(ssh.calls.length, 0);
});

test('verify uses HACTL_TOKEN for the context HACTL_CONTEXT names', async () => {
  const { home, keychain, fetch, ssh, ha } = await verifySetup();
  ha.token = 'env-secret-verifyToken';
  const result = await hactl(['ctx', 'verify'], {
    home,
    keychain,
    fetch,
    ssh,
    ha,
    env: { HACTL_CONTEXT: 'home-c', HACTL_TOKEN: 'env-secret-verifyToken' }
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(fetch.requests[0]?.init?.headers, {
    Authorization: 'Bearer env-secret-verifyToken'
  });
});

test('a docker context on a HAOS host fails with install_mismatch suggesting haos', async () => {
  const { run, ssh } = await verifySetup({ config: apiConfig });
  const result = await run('home-b');
  assertFails(result, 'install_mismatch');
  assert.match(result.stderr, /hactl ctx set home-b --install haos/);
  assert.equal(ssh.calls.length, 0);
});

test('a haos context without a Supervisor fails with install_mismatch suggesting docker', async () => {
  const { run } = await verifySetup({ config: withoutHassio });
  const result = await run('home-a');
  assertFails(result, 'install_mismatch');
  assert.match(result.stderr, /hactl ctx set home-a --install docker --container <name>/);
});

test('a context without ssh makes no SSH call', async () => {
  const { run, ssh } = await verifySetup();
  const result = await run('home-c');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { http: true, websocket: true });
  assert.equal(result.stdout.includes(verifyToken), false);
  assert.equal(ssh.calls.length, 0);
});

test('a stopped container fails with container_not_running naming the container and target', async () => {
  const { run, ssh } = await verifySetup();
  ssh.respond = (command) => (command.startsWith('docker inspect') ? { stdout: 'false\n' } : {});
  const result = await run('home-b');
  assertFails(result, 'container_not_running');
  assert.match(result.stderr, /"ha".*lex@server/);
});

test('an SSH user that cannot run docker fails with container_not_running', async () => {
  const { run, ssh } = await verifySetup();
  ssh.respond = () => ({
    code: 1,
    stderr: 'permission denied while trying to connect to the Docker daemon socket'
  });
  const result = await run('home-b');
  assertFails(result, 'container_not_running');
  assert.match(result.stderr, /permission denied/);
});

test('a haos SSH add-on without /config fails with config_dir_missing naming /config', async () => {
  const { run, ssh } = await verifySetup();
  ssh.respond = (command) => (command.startsWith('test -r') ? { code: 1 } : {});
  const result = await run('home-a');
  assertFails(result, 'config_dir_missing');
  assert.match(result.stderr, /\/config\/.HA_VERSION/);
  assert.match(result.stderr, /SSH app \(add-on\) that exposes `\/config`/);
});

test('a container without /config fails with config_dir_missing suggesting --container', async () => {
  const { run, ssh } = await verifySetup();
  ssh.respond = (command) =>
    command.startsWith('docker inspect') ? { stdout: 'true\n' } : { code: 1 };
  const result = await run('home-b');
  assertFails(result, 'config_dir_missing');
  assert.match(result.stderr, /Check that \/config is readable/);
  assert.match(result.stderr, /hactl ctx set home-b --container <name>/);
});

test('an SSH login failure fails with ssh_failed', async () => {
  const { run, ssh } = await verifySetup();
  ssh.respond = () => ({ code: 255, stderr: 'root@a.example: Permission denied (publickey).' });
  assertFails(await run('home-a'), 'ssh_failed');
});

test('haos checks /config directly over SSH', async () => {
  const { run, ssh } = await verifySetup();
  assert.equal((await run('home-a')).exitCode, 0);
  assert.deepEqual(ssh.calls, [
    { target: 'root@a.example', command: 'test -r /config/.HA_VERSION' }
  ]);
});

test('docker checks the container, then /config inside it, with quoted arguments', async () => {
  const { run, ssh } = await verifySetup();
  assert.equal((await run('home-b')).exitCode, 0);
  assert.deepEqual(ssh.calls, [
    { target: 'lex@server', command: "docker inspect -f '{{.State.Running}}' 'ha'" },
    { target: 'lex@server', command: "docker exec 'ha' test -r /config/.HA_VERSION" }
  ]);
});

test('verify checks WebSocket auth after HTTP and before SSH, and closes it', async () => {
  const { run, ha, ssh } = await verifySetup();
  const result = await run('home-a');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { http: true, websocket: true, ssh: true });
  assert.equal(result.stdout.includes(verifyToken), false);
  assert.deepEqual(ha.urls, ['wss://a.example/api/websocket']);
  assert.equal(ha.closes, 1);
  assert.equal(ssh.calls.length, 1);
});

test('an unreachable WebSocket fails before any SSH call', async () => {
  const { run, ha, ssh } = await verifySetup();
  ha.mode = 'refuse';
  const result = await run('home-a');
  assertFails(result, 'unreachable');
  assert.equal(ssh.calls.length, 0);
});

test('a token refused over WebSocket fails with unauthorized before SSH', async () => {
  const { run, ha, ssh } = await verifySetup();
  ha.token = 'some-other-verifyToken';
  const result = await run('home-a');
  assertFails(result, 'unauthorized');
  assert.equal(ssh.calls.length, 0);
});
