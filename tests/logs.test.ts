import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once as onceEvent } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openHttpStream, type HttpStream } from '../src/stream.ts';
import {
  FakeFetch,
  FakeHa,
  FakeKeychain,
  fakeTool,
  hactl,
  jsonResponse,
  tempDir
} from './helpers.ts';

const token = 'abc.def.ghi';

async function setup() {
  const home = await tempDir();
  const keychain = new FakeKeychain();
  const options = { home, keychain };
  await hactl(['ctx', 'set', 'home-a', '--url', 'https://a.example', '--install', 'haos'], options);
  await hactl(['ctx', 'use', 'home-a'], options);
  keychain.tokens.set('home-a', token);
  return options;
}

const withLines = (...lines: string[]) => {
  const ha = new FakeHa();
  ha.logs = lines;
  return ha;
};

test('the Core log is printed as redacted plain lines', async () => {
  const ha = withLines('\x1b[33mone password=hunter2\x1b[0m', `two ${token}`);
  const result = await hactl(['logs'], { ...(await setup()), ha });
  assert.equal(result.stdout, 'one password=REDACTED\ntwo REDACTED\n');
  assert.equal(result.exitCode, 0);
  assert.equal(ha.closes, 1);
});

test('an empty log prints nothing', async () => {
  const result = await hactl(['logs'], { ...(await setup()), ha: withLines() });
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ['', '', 0]);
});

test('--lines counts lines of text, and takes what there is', async () => {
  const options = await setup();
  const ha = () => withLines('a', 'b\nc\nd');
  assert.equal((await hactl(['logs', '--lines', '2'], { ...options, ha: ha() })).stdout, 'c\nd\n');
  assert.equal(
    (await hactl(['logs', '--lines', '1000'], { ...options, ha: ha() })).stdout,
    'a\nb\nc\nd\n'
  );
});

test('bad usage opens no connection', async () => {
  const options = await setup();
  await Promise.all(
    [
      ['logs', '--lines', '0'],
      ['logs', '--lines', '1.5'],
      ['logs', 'supervisor', '--integration', 'demo'],
      ['logs', '-f']
    ].map(async (args) => {
      const ha = new FakeHa();
      const result = await hactl(args, { ...options, ha });
      assert.match(result.stderr, /usage_error/, args.join(' '));
      assert.equal(ha.urls.length, 0);
    })
  );
});

test('--integration is passed on, and an unknown one is not_found', async () => {
  const options = await setup();
  const ha = withLines('x');
  await hactl(['logs', '--integration', 'demo'], { ...options, ha });
  assert.equal(ha.sent.at(-1)?.['integration'], 'demo');
  const unknown = new FakeHa();
  unknown.failures['system_log/subscribe_raw'] = {
    code: 'not_found',
    message: 'Integration not found'
  };
  const result = await hactl(['logs', '--integration', 'nope'], { ...options, ha: unknown });
  assert.match(result.stderr, /^not_found: .*nope/);
  assert.equal(result.stdout, '');
});

test('a refused non-admin fails with ha_error naming the admin token', async () => {
  const ha = new FakeHa();
  ha.failures['system_log/subscribe_raw'] = { code: 'unauthorized', message: 'Unauthorized' };
  const result = await hactl(['logs'], { ...(await setup()), ha });
  assert.match(result.stderr, /^ha_error: .*admin/);
  assert.equal(result.stdout, '');
});

test('--follow prints new records and fails with unreachable when the connection drops', async () => {
  const ha = withLines('old');
  ha.onLogs = () => {
    ha.emit(['new token=abc']);
    ha.drop();
  };
  const result = await hactl(['logs', '--follow', '--lines', '1'], { ...(await setup()), ha });
  assert.equal(result.stdout, 'old\nnew token=REDACTED\n');
  assert.match(result.stderr, /^unreachable: /);
  assert.equal(result.exitCode, 1);
});

test('--follow ends quietly when the reader closes the output', async () => {
  const ha = withLines('old');
  let close: () => void = () => undefined;
  ha.onLogs = () => close();
  const result = await hactl(['logs', '--follow'], {
    ...(await setup()),
    ha,
    stdoutClosed: () => new Promise((resolve) => (close = resolve))
  });
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ['old\n', '', 0]);
});

const supervised = () => {
  const fetch = new FakeFetch();
  fetch.respond = () =>
    jsonResponse({ version: '1', state: 'RUNNING', components: ['hassio', 'api'] });
  const ha = new FakeHa();
  ha.results['supervisor/api'] = { addons: [{ slug: 'example_app' }] };
  return { fetch, ha };
};

test('Supervisor log connection errors redact the active token', async () => {
  const options = { ...(await setup()), ...supervised() };
  const rejected = await hactl(['logs', 'supervisor'], {
    ...options,
    httpStream: async () => {
      throw new Error(`connection refused: ${token}`);
    }
  });
  assert.match(rejected.stderr, /^unreachable: .*connection refused: REDACTED/);
});

test('Supervisor log stream errors redact the active token', async () => {
  const options = { ...(await setup()), ...supervised() };
  const interrupted = await hactl(['logs', 'supervisor', '--follow'], {
    ...options,
    httpStream: async () => ({
      status: 200,
      body: (async function* () {
        yield 'first\n';
        throw new Error(`stream reset: ${token}`);
      })(),
      close() {}
    })
  });
  assert.equal(interrupted.stdout, 'first\n');
  assert.match(interrupted.stderr, /^unreachable: .*stream reset: REDACTED/);
});

test(
  'Ctrl+C during Supervisor log startup ignores late errors and closes the stream',
  { timeout: 5000 },
  async () => {
    const fetch = new FakeFetch();
    const config = Promise.withResolvers<Response>();
    fetch.respond = () => config.promise;
    const opening = Promise.withResolvers<Awaited<ReturnType<HttpStream>>>();
    const started = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    let interrupt = () => {};
    const result = hactl(['logs', 'supervisor', '--follow'], {
      ...(await setup()),
      fetch,
      onInterrupt(listener) {
        interrupt = listener;
        return () => {};
      },
      httpStream() {
        started.resolve();
        return opening.promise;
      }
    });
    await started.promise;
    interrupt();
    const output = await result;
    assert.deepEqual([output.stdout, output.stderr, output.exitCode], ['', '', 0]);
    config.reject(new Error('connection lost'));
    opening.resolve({
      status: 200,
      body: (async function* () {
        yield 'ignored\n';
      })(),
      close: closed.resolve
    });
    await closed.promise;
  }
);

function fakeStream(chunks: readonly string[], status = 200) {
  const requests: { url: string; headers: Readonly<Record<string, string>> }[] = [];
  let closes = 0;
  const httpStream: HttpStream = async (url, headers) => {
    requests.push({ url, headers });
    return {
      status,
      body: (async function* () {
        yield* chunks;
      })(),
      close: () => {
        closes += 1;
      }
    };
  };
  return {
    requests,
    httpStream,
    get closed() {
      return closes;
    }
  };
}

test('supervisor and app logs print 100 lines by default, joining split lines', async () => {
  const options = await setup();
  await Promise.all(
    (
      [
        ['supervisor', 'supervisor'],
        ['example_app', 'addons/example_app']
      ] as const
    ).map(async ([source, root]) => {
      const stream = fakeStream(['\x1b[32mfir', 'st\x1b[0m\npassword=x\nla', 'st\n']);
      const result = await hactl(['logs', source], { ...options, ...supervised(), ...stream });
      assert.equal(result.stdout, 'first\npassword=REDACTED\nlast\n');
      assert.deepEqual(stream.requests, [
        {
          url: `https://a.example/api/hassio/${root}/logs?lines=100`,
          headers: { Authorization: `Bearer ${token}` }
        }
      ]);
    })
  );
});

test('--lines 1 asks Supervisor for 2 and prints the last', async () => {
  const options = await setup();
  const once = fakeStream(['a\nb\n']);
  const result = await hactl(['logs', 'supervisor', '--lines', '1'], {
    ...options,
    ...supervised(),
    ...once
  });
  assert.equal(result.stdout, 'b\n');
  assert.match(once.requests[0]?.url ?? '', /logs\?lines=2$/);
  const followed = fakeStream(['a\nb\n', 'c\n']);
  const follow = await hactl(['logs', 'supervisor', '--lines', '1', '--follow'], {
    ...options,
    ...supervised(),
    ...followed
  });
  assert.equal(follow.stdout, 'b\nc\n');
  assert.match(follow.stderr, /^unreachable: /);
  assert.match(followed.requests[0]?.url ?? '', /logs\/follow\?lines=2$/);
});

test('no Supervisor, an unknown app and a non-admin', async () => {
  const options = await setup();
  const plain = supervised();
  plain.fetch.respond = () => jsonResponse({ version: '1', state: 'RUNNING', components: [] });
  const none = await hactl(['logs', 'supervisor'], { ...options, ...plain });
  assert.match(none.stderr, /^ha_error: .*needs Supervisor/);
  const sources = ['supervisor', 'example_app'];
  const streams = sources.map(() => fakeStream(['x\n']));
  const results = await Promise.all(
    sources.map((source, index) =>
      hactl(['logs', source], { ...options, ...plain, ...streams[index] })
    )
  );
  results.forEach((result, index) => {
    assert.match(result.stderr, /^ha_error: .*needs Supervisor/, sources[index]);
    assert.equal(result.stdout, '');
    assert.equal(streams[index]?.closed, 1, sources[index]);
  });

  const missing = supervised();
  const stream = fakeStream(['x\n']);
  const unknownApp = await hactl(['logs', 'nope'], { ...options, ...missing, ...stream });
  assert.match(unknownApp.stderr, /^not_found: app "nope" is not installed/);
  assert.equal(stream.closed, 1);

  const refused = await hactl(['logs', 'supervisor'], {
    ...options,
    ...supervised(),
    ...fakeStream([], 401)
  });
  assert.match(refused.stderr, /^ha_error: .*admin/);

  const app = supervised();
  app.ha.failures['supervisor/api'] = { code: 'unauthorized', message: 'Unauthorized' };
  assert.match((await hactl(['logs', 'x'], { ...options, ...app })).stderr, /^ha_error: .*admin/);
  for (const result of [none, unknownApp, refused]) {
    assert.equal(result.stdout, '');
  }
});

test('logs supervisor opens no WebSocket', async () => {
  const options = await setup();
  const sup = supervised();
  const result = await hactl(['logs', 'supervisor'], {
    ...options,
    ...sup,
    ...fakeStream(['x\n'])
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(sup.ha.urls, []);
});

async function serve(t: TestContext, listener: RequestListener): Promise<string> {
  const server = createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}

test('the executable exits 0 on Ctrl+C while following a log', { timeout: 5000 }, async (t) => {
  const url = await serve(t, (request, response) => {
    if (request.url === '/api/config') {
      response.end(JSON.stringify({ version: '1', state: 'RUNNING', components: ['hassio'] }));
    } else {
      response.write('first log line\n');
    }
  });
  const home = await tempDir();
  const env = {
    XDG_CONFIG_HOME: home,
    PATH: await fakeTool(
      process.platform === 'darwin' ? 'security' : 'secret-tool',
      `read -r ignored || :\nprintf '%s\\n' '${token}'`
    )
  };
  const created = await hactl(['ctx', 'set', 'test', '--url', url, '--install', 'haos'], {
    home,
    env
  });
  assert.equal(created.exitCode, 0, created.stderr);
  const selected = await hactl(['ctx', 'use', 'test'], { home, env });
  assert.equal(selected.exitCode, 0, selected.stderr);
  const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
  const child = spawn(
    process.execPath,
    [
      '--import',
      path('../scripts/register-ark.ts'),
      path('../src/cli.ts'),
      'logs',
      'supervisor',
      '--follow'
    ],
    { cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  t.after(() => {
    child.kill('SIGKILL');
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk;
    if (stdout.includes('\n')) {
      child.kill('SIGINT');
    }
  });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
  });
  assert.deepEqual(await onceEvent(child, 'close'), [0, null], stderr);
  assert.equal(stdout, 'first log line\n');
  assert.equal(stderr, '');
});

const read = async (body: AsyncIterable<string>) => {
  let text = '';
  for await (const chunk of body) {
    text += chunk;
  }
  return text;
};

test('the stream sends the token only as a header and outlasts the header timeout', async (t) => {
  let seen: [string | undefined, string | undefined] = [undefined, undefined];
  const url = await serve(t, (request, response) => {
    seen = [request.url, request.headers.authorization];
    response.write('fir');
    setTimeout(() => response.end('st\n'), 60);
  });
  const response = await openHttpStream(`${url}logs?lines=2`, { Authorization: 'Bearer t' }, 20);
  assert.equal(await read(response.body), 'first\n');
  assert.deepEqual(seen, ['/logs?lines=2', 'Bearer t']);
});

test('the stream reports statuses, follows no redirect and times out without headers', async (t) => {
  let requests = 0;
  const url = await serve(t, (request, response) => {
    requests++;
    if (request.url === '/silent') {
      return;
    }
    response.writeHead(request.url === '/401' ? 401 : 302, { location: '/elsewhere' }).end();
  });
  assert.equal((await openHttpStream(`${url}401`, {})).status, 401);
  assert.equal((await openHttpStream(`${url}302`, {})).status, 302);
  assert.equal(requests, 2);
  await assert.rejects(openHttpStream(`${url}silent`, {}, 20), /no answer/);
});

test('a broken stream throws', async (t) => {
  const url = await serve(t, (_, response) => {
    response.write('a');
    setTimeout(() => response.destroy(), 10);
  });
  await assert.rejects(read((await openHttpStream(url, {})).body));
});
