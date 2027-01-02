import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import {
  HaError,
  SshFailedError,
  SshNotConfiguredError,
  TimeoutError,
  UnauthorizedError,
  UnreachableError
} from '../../src/core/errors.ts';
import { getConfig, getJson, haReader } from '../../src/ha/http.ts';
import { createSshRunner, configScope, runRemote, shellQuote } from '../../src/ha/ssh.ts';
import { openHa } from '../../src/ha/websocket.ts';
import type { ContextDefinition } from '../../src/local/contexts.ts';
import { Secret } from '../../src/local/secret.ts';
import { fixedLogin, type Login } from '../../src/local/session.ts';
import { tempDir } from '../temp-dir.ts';
import { FakeHa, jsonResponse } from './fake-ha.ts';
import { FakeFetch, FakeKeychain, FakeSsh, fakeTool, hactl, setup } from './helpers.ts';

const token = new Secret('abc.def.ghi');

test('inspection shares pending reads but not filters, failures across inspections or later snapshots', async () => {
  const { ha } = await setup();
  const session = await openHa(ha.connect, active());
  try {
    const read = haReader(session);
    ha.results['config_entries/get'] = [];
    await Promise.all([read('configEntries'), read('configEntries'), read('helperEntries')]);
    assert.deepEqual(
      ha.sent.filter((m) => m['type'] === 'config_entries/get').map((m) => m['type_filter']),
      [undefined, ['helper']]
    );
    ha.failures['config/device_registry/list'] = 'denied';
    await Promise.all([
      assert.rejects(read('deviceRegistry'), HaError),
      assert.rejects(read('deviceRegistry'), HaError)
    ]);
    assert.equal(ha.sent.filter((m) => m['type'] === 'config/device_registry/list').length, 1);
    delete ha.failures['config/device_registry/list'];
    ha.results['config/device_registry/list'] = [{ id: 'new' }];
    assert.deepEqual(await haReader(session)('deviceRegistry'), [{ id: 'new' }]);
  } finally {
    session.close();
  }
});
const context = (url = 'https://ha.example/'): ContextDefinition => ({
  mode: 'read-only',
  name: 'home-b',
  url
});
const active = (url?: string, source: Login['source'] = 'token') => ({
  context: context(url),
  ...fixedLogin(token, source)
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

test('silent Recorder requests time out rather than reporting a lost connection', async () => {
  await Promise.all(
    ['recorder/get_statistics_metadata', 'recorder/statistics_during_period'].map(
      async (command) => {
        const ha = new FakeHa();
        const session = await openHa(
          (url, events) => {
            const socket = ha.connect(url, events);
            return {
              ...socket,
              send: (data) => {
                if (!data.includes(command)) socket.send(data);
              }
            };
          },
          active(),
          20
        );
        await assert.rejects(session.send(command), TimeoutError);
      }
    )
  );
});

test('media commands get a minute to answer, other commands keep ten seconds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fail = async (command: string, ms: number): Promise<unknown> => {
    const ha = new FakeHa();
    const session = await openHa((url, events) => {
      const socket = ha.connect(url, events);
      return { ...socket, send: (data) => void (data.includes(command) || socket.send(data)) };
    }, active());
    let error: unknown;
    const sent = session.send(command).catch((reason: unknown) => (error = reason));
    t.mock.timers.tick(ms - 1);
    await Promise.resolve();
    assert.equal(error, undefined, command);
    t.mock.timers.tick(1);
    await sent;
    return error;
  };
  for (const command of ['media_source/browse_media', 'media_source/resolve_media'])
    // eslint-disable-next-line no-await-in-loop -- The commands share one mocked clock.
    assert.ok((await fail(command, 60_000)) instanceof TimeoutError);
  assert.ok((await fail('get_states', 10_000)) instanceof UnreachableError);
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

test('a rejected token fails with unauthorized and a login hint', async () => {
  const ha = new FakeHa();
  ha.token = 'other';
  await assert.rejects(openHa(ha.connect, active()), (error: unknown) => {
    assert.ok(error instanceof UnauthorizedError);
    assert.match(error.hint ?? '', /hactl context login home-b --token/);
    return true;
  });
});

test('a rejected environment token fails with unauthorized and an HACTL_TOKEN hint', async () => {
  const ha = new FakeHa();
  ha.token = 'other';
  await assert.rejects(openHa(ha.connect, active(undefined, 'env')), (error: unknown) => {
    assert.ok(error instanceof UnauthorizedError);
    assert.match(error.hint ?? '', /HACTL_TOKEN/);
    assert.equal((error.hint ?? '').includes('login'), false);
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

test('a message that is not HA JSON fails with ha_error', async () => {
  const ha = new FakeHa();
  ha.mode = 'garbage';
  await assert.rejects(openHa(ha.connect, active()), HaError);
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

test("an HTTP refusal's JSON message follows the status in ha_error", async () => {
  const fake = new FakeFetch();
  fake.respond = () =>
    jsonResponse(
      { message: "Message malformed: required key not provided @ data['entities']" },
      400
    );
  await assert.rejects(
    getJson(fake.fetch, active(), '/api/config/scene/config/movie_night', {
      method: 'POST',
      body: { name: 'Movie night' }
    }),
    (error: unknown) => {
      assert.ok(error instanceof HaError);
      assert.equal(
        error.message,
        "POST /api/config/scene/config/movie_night returned HTTP 400: Message malformed: required key not provided @ data['entities']"
      );
      return true;
    }
  );
});

test('an editor write refused with 404 and a message keeps the editor hint', async () => {
  const { run, fetch } = await setup();
  const respond = fetch.respond;
  fetch.respond = (request) =>
    request.init?.method === 'POST' && request.url.includes('/api/config/scene/config/')
      ? jsonResponse({ message: 'Resource not found' }, 404)
      : respond(request);
  const result = await run(
    ['apply', 'scene', 'movie_night', '--file', '-'],
    "name: Movie night\nentities:\n  light.kitchen:\n    state: 'on'\n"
  );
  assert.match(
    result.stderr,
    /ha_error: POST \/api\/config\/scene\/config\/movie_night returned HTTP 404: Resource not found/
  );
  assert.match(result.stderr, /editor-managed, not defined in YAML/);
});

test('the redirect hint names context set --url', async () => {
  const fake = new FakeFetch();
  fake.respond = () => {
    throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
  };
  await assert.rejects(getConfig(fake.fetch, active()), (error: unknown) => {
    assert.ok(error instanceof UnreachableError);
    assert.match(error.hint ?? '', /hactl context set home-b --url/);
    return true;
  });
});

test('the 401 hint names context login', async () => {
  const fake = new FakeFetch();
  fake.respond = () => new Response('', { status: 401 });
  await assert.rejects(getConfig(fake.fetch, active()), (error: unknown) => {
    assert.ok(error instanceof UnauthorizedError);
    assert.match(error.hint ?? '', /^Store a new token with `hactl context login home-b --token`/);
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

test('shellQuote survives spaces and single quotes in a remote shell', async () => {
  const value = "/opt/my ha/it's config";
  const { stdout } = await promisify(execFile)('/bin/sh', ['-c', `printf %s ${shellQuote(value)}`]);
  assert.equal(stdout, value);
});

test('a context without ssh fails with ssh_not_configured', () => {
  assert.throws(
    () =>
      configScope({
        name: 'home-c',
        mode: 'read-only',
        url: 'https://x'
      }),
    (error: unknown) => {
      assert.ok(error instanceof SshNotConfiguredError);
      assert.match(error.hint ?? '', /hactl context set home-c --ssh <target>/);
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

test("other exit codes are the remote command's and come back to the caller", async () => {
  const ssh = new FakeSsh();
  ssh.respond = () => ({ code: 1, stderr: 'nope' });
  assert.deepEqual(await runRemote(ssh.run, 'lex@server', 'false'), {
    code: 1,
    stdout: Buffer.alloc(0),
    stderr: 'nope'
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
  {
    name: 'home-a',
    mode: 'read-only',
    url: 'https://a.example',
    ssh: { target: 'root@a.example', install: 'haos' }
  },
  {
    name: 'home-b',
    mode: 'read-only',
    url: 'https://b.example',
    ssh: { target: 'lex@server', install: 'docker', container: 'ha' }
  },
  { name: 'home-c', mode: 'read-only', url: 'https://c.example' }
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
    return hactl(['context', 'verify', ...args], { home, keychain, fetch, ssh, ha });
  };
  return { home, run, keychain, fetch, ssh, ha };
}

function assertFails(result: { exitCode: number; stdout: string; stderr: string }, code: string) {
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, new RegExp(`^${code}: `));
}

test('a missing token fails with token_missing before any request or SSH call', async () => {
  const { run, keychain, fetch, ssh } = await verifySetup();
  keychain.tokens.delete('home-b');
  assertFails(await run('home-b'), 'token_missing');
  assert.equal(fetch.requests.length, 0);
  assert.equal(ssh.calls.length, 0);
});

test('API-only verification works without a Supervisor or SSH', async () => {
  const { run, ssh } = await verifySetup({ config: withoutHassio });
  const result = await run('home-c');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { http: true, websocket: true });
  assert.equal(ssh.calls.length, 0);
});

test('verify uses HACTL_TOKEN for the context HACTL_CONTEXT names', async () => {
  const { home, keychain, fetch, ssh, ha } = await verifySetup();
  ha.token = 'env-secret-verifyToken';
  const result = await hactl(['context', 'verify'], {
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
  assert.match(result.stderr, /hactl context set home-b --install haos/);
  assert.equal(ssh.calls.length, 0);
});

test('a haos context without a Supervisor fails with install_mismatch suggesting docker', async () => {
  const { run } = await verifySetup({ config: withoutHassio });
  const result = await run('home-a');
  assertFails(result, 'install_mismatch');
  assert.match(result.stderr, /hactl context set home-a --install docker --container <name>/);
});

test('a stopped container fails with container_not_running naming the container and target', async () => {
  const { run, ssh } = await verifySetup();
  ssh.respond = (command) => (command.startsWith('docker inspect') ? { stdout: 'false\n' } : {});
  const result = await run('home-b');
  assertFails(result, 'container_not_running');
  assert.match(result.stderr, /"ha".*lex@server/);
});

test('a haos SSH add-on without /config fails with config_dir_missing naming /config', async () => {
  const { run, ssh } = await verifySetup();
  ssh.respond = (command) => (command.startsWith('test -r') ? { code: 1 } : {});
  const result = await run('home-a');
  assertFails(result, 'config_dir_missing');
  assert.match(result.stderr, /\/config\/.HA_VERSION/);
  assert.match(result.stderr, /SSH app \(add-on\) that exposes `\/config`/);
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

test('a token refused over WebSocket fails with unauthorized before SSH', async () => {
  const { run, ha, ssh } = await verifySetup();
  ha.token = 'some-other-verifyToken';
  const result = await run('home-a');
  assertFails(result, 'unauthorized');
  assert.equal(ssh.calls.length, 0);
});

test('verify checks the active context', async () => {
  const { run, fetch } = await verifySetup({ active: 'home-c' });
  const result = await run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(fetch.requests[0]?.url, 'https://c.example/api/config');
});

test('an environment token refused over WebSocket fails unauthorized naming HACTL_TOKEN', async () => {
  const { home, keychain, fetch, ssh, ha } = await verifySetup();
  ha.token = 'some-other-token';
  const result = await hactl(['context', 'verify'], {
    home,
    keychain,
    fetch,
    ssh,
    ha,
    env: { HACTL_CONTEXT: 'home-c', HACTL_TOKEN: 'env-secret-token' }
  });
  assertFails(result, 'unauthorized');
  assert.match(result.stderr, /HACTL_TOKEN/);
  assert.equal(ssh.calls.length, 0);
});
