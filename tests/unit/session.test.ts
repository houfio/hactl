import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { resolveActiveContext } from '../../src/local/active.ts';
import { decodeCredential, encodeCredential } from '../../src/local/credential.ts';
import { Secret } from '../../src/local/secret.ts';
import { jsonResponse, saveAsHa } from './fake-ha.ts';
import { hactl, setup, speedUp } from './helpers.ts';

const clientId = 'http://127.0.0.1:34343/hactl';
const now = Temporal.Now.instant();
const refresh = 'fake-refresh';
const verify = ['context', 'verify'];
const logout = ['context', 'logout', 'home'];

test('a damaged record is never used as a bearer and can be replaced or deleted', async () => {
  const env = await setup();
  const damaged = 'hactl.oauth.1.invalid';
  env.keychain.tokens.set('home', damaged);
  assert.match((await env.run(['context', 'list'])).stdout, /"unknown"/);
  assert.match((await env.run(verify)).stderr, /^config_error:/);
  assert.deepEqual(env.fetch.requests, []);
  const replace = await hactl(['context', 'login', 'home', '--token'], {
    ...env,
    tokenInput: env.ha.token
  });
  assert.equal(replace.exitCode, 0, replace.stderr);
  assert.match(replace.stderr, /invalid credential/);
  env.keychain.tokens.set('home', damaged);
  const deleted = await env.run(['context', 'delete', 'home']);
  assert.equal(deleted.exitCode, 0, deleted.stderr);
  assert.equal(env.keychain.tokens.has('home'), false);
});
async function fixture(remaining = 0) {
  const env = await setup({ mode: 'read-only' });
  const raw = encodeCredential({
    type: 'oauth',
    url: 'https://ha.example',
    clientId,
    expiresAt: now.epochMilliseconds + remaining,
    token: new Secret(env.ha.token),
    refresh: new Secret(refresh)
  });
  await env.keychain.set('home', raw);
  const normal = env.fetch.respond;
  env.fetch.respond = (req) => {
    if (req.url.endsWith('/auth/token'))
      return jsonResponse({ access_token: env.ha.token, expires_in: 1800, token_type: 'Bearer' });
    if (req.url.endsWith('/auth/revoke')) return new Response('');
    return normal(req);
  };
  const run = (...args: string[]) => hactl(args, { ...env, now });
  return { ...env, run, raw };
}

test('listing, denied writes and failed local checks never renew a session', async () => {
  const { run, fetch } = await fixture();
  const [entry] = (await run('context', 'list')).json() as { auth: string }[];
  assert.equal(entry?.auth, 'oauth');
  assert.ok(!('token' in entry));
  assert.match((await run('restart')).stderr, /^read_only:/);
  assert.match((await run('init', 'packages', '--dry-run')).stderr, /^ssh_not_configured:/);
  assert.deepEqual(fetch.requests, []);
});

test('exactly sixty seconds remaining still uses the cached bearer', async () => {
  const { run, fetch } = await fixture(60_000);
  const result = await run(...verify);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(
    fetch.requests.map((r) => r.url),
    ['https://ha.example/api/config']
  );
});

test('a pending renewal lets unrelated profiles change but protects its own URL', async (t) => {
  const { run, fetch } = await fixture();
  const respond = fetch.respond;
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  fetch.respond = async (request) => {
    if (request.url.endsWith('/auth/token')) {
      started.resolve();
      await finish.promise;
    }
    return respond(request);
  };
  const verifying = run(...verify);
  await started.promise;
  let time = 0;
  const clock = t.mock.method(Date, 'now', () => (time += 13_000));
  try {
    const other = await run(
      'context',
      'set',
      'other',
      '--url',
      'https://other.example',
      '--mode',
      'read-only'
    );
    assert.equal(other.exitCode, 0, other.stderr);
    const blocked = await run('context', 'set', 'home', '--url', 'https://changed.example');
    assert.match(blocked.stderr, /^conflict:.*credential/);
  } finally {
    clock.mock.restore();
    finish.resolve();
  }
  const result = await verifying;
  assert.equal(result.exitCode, 0, result.stderr);
});

test('concurrent readers refresh once with the original client and retain a non-rotating grant', async () => {
  const { run, fetch, keychain, ha } = await fixture(59_999);
  ha.token = 'new-access';
  const results = await Promise.all([run(...verify), run(...verify)]);
  for (const result of results) assert.equal(result.exitCode, 0, result.stderr);
  const requests = fetch.requests.filter((r) => r.url.endsWith('/auth/token'));
  assert.equal(requests.length, 1);
  const form = new URLSearchParams(String(requests[0]?.init?.body));
  assert.equal(form.get('refresh_token'), refresh);
  assert.equal(form.get('client_id'), clientId);
  const raw = await keychain.get('home');
  assert.ok(raw);
  const next = decodeCredential(raw);
  assert.equal(next.type, 'oauth');
  assert.equal(next.refresh.reveal(), refresh);
  assert.equal(next.token.reveal(), ha.token);
});

test('refresh failures never run the pending command or disclose provider responses', async () => {
  const { run, fetch, keychain, raw, ha } = await fixture();
  fetch.respond = () => {
    throw new Error('private');
  };
  assert.match((await run(...verify)).stderr, /^unreachable:/);
  fetch.respond = () => jsonResponse({ error: 'invalid_grant', error_description: 'private' }, 400);
  const failure = await run(...verify);
  assert.match(failure.stderr, /^unauthorized:.*home.*\nhint: .*context login home/);
  assert.doesNotMatch(failure.stderr, /private|fake-refresh/);
  assert.equal(keychain.tokens.get('home'), raw.reveal());
  assert.equal(fetch.requests.length, 2);
  assert.deepEqual(ha.urls, []);
});

test('changed URL never receives the old grant, even for revocation', async () => {
  const { run, fetch } = await fixture();
  await run('context', 'set', 'home', '--url', 'https://another.example');
  assert.match((await run(...verify)).stderr, /^unauthorized:.*another URL/);
  assert.match((await run(...logout)).stderr, /^unauthorized:.*another URL/);
  assert.deepEqual(fetch.requests, []);
});

test('logout waits for confirmation, can be retried and is idempotent', async () => {
  const { run, fetch, keychain } = await fixture();
  fetch.respond = () => jsonResponse({ message: 'private' }, 500);
  const failed = await run(...logout);
  assert.match(failed.stderr, /^ha_error:.*\nhint: .*revoke/);
  assert.doesNotMatch(failed.stderr, /private/);
  assert.ok(keychain.tokens.has('home'));
  fetch.respond = () => new Response('');
  assert.equal(((await run(...logout)).json() as { auth: string }).auth, 'missing');
  assert.equal((await run(...logout)).exitCode, 0);
  assert.equal(fetch.requests.length, 2);
  assert.equal(keychain.tokens.has('home'), false);
});

test('local deletion warns about OAuth even when the environment overrides the login', async () => {
  const env = await fixture();
  const result = await hactl(['context', 'delete', 'home'], {
    ...env,
    env: { HACTL_CONTEXT: 'home', HACTL_TOKEN: 'override' }
  });
  assert.match(result.stderr, /did not revoke/);
  assert.deepEqual(env.fetch.requests, []);
  assert.equal(env.keychain.tokens.has('home'), false);
});

test('replacing OAuth revokes its grant; manual logout leaves environment access intact', async () => {
  const env = await fixture();
  const result = await hactl(['context', 'login', 'home', '--token'], {
    ...env,
    tokenInput: env.ha.token
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(env.fetch.requests.at(-1)?.url, 'https://ha.example/auth/revoke');
  const out = await hactl(logout, {
    ...env,
    env: { HACTL_CONTEXT: 'home', HACTL_TOKEN: 'override' }
  });
  assert.equal((out.json() as { auth: string }).auth, 'env');
  assert.equal(env.fetch.requests.length, 2);
  assert.equal(env.keychain.tokens.has('home'), false);
});

test('logout wins over a stale refresh snapshot', async () => {
  const { run, keychain, fetch } = await fixture();
  const read = keychain.get;
  let first = true;
  keychain.get = async (name) => {
    const raw = await read(name);
    if (first) {
      first = false;
      assert.equal((await run(...logout)).exitCode, 0);
    }
    return raw;
  };
  assert.match((await run(...verify)).stderr, /^conflict:/);
  assert.equal(keychain.tokens.has('home'), false);
  assert.deepEqual(
    fetch.requests.map((r) => r.url),
    ['https://ha.example/auth/revoke']
  );
});

test('restart renews a session that expires while HA is down, without a rejected login', async (t) => {
  speedUp(t);
  const env = await fixture(100_000);
  await env.run('context', 'set', 'home', '--mode', 'read-write');
  env.ha.results['get_config'] = { version: '2026.12.0', state: 'RUNNING' };
  const old = env.ha.token;
  const options = { ...env, now };
  env.ha.onCommand = (command) => {
    if (command !== 'call_service') return;
    env.ha.token = 'new-access';
    options.now = now.add({ seconds: 100 });
    env.ha.drop();
  };
  const respond = env.fetch.respond;
  let renewals = 0;
  env.fetch.respond = (request) => {
    if (request.url.endsWith('/auth/token') && ++renewals === 1) throw new TypeError('down');
    return respond(request);
  };
  const result = await hactl(['restart'], options);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(renewals, 2);
  assert.deepEqual(
    env.ha.sent.filter((m) => m['type'] === 'auth').map((m) => m['access_token']),
    [old, 'new-access']
  );
});

/** HA enforces the bearer; the login expires once a script was read, written or read back. */
async function expiringSync(moment: 'read' | 'write' | 'verify') {
  const env = await fixture(100_000);
  await env.run('context', 'set', 'home', '--mode', 'read-write');
  await mkdir(join(env.home, 'scripts'));
  await writeFile(join(env.home, '.hactl.json'), '{"context":"home"}');
  const old = env.ha.token;
  const options = { ...env, now };
  const respond = env.fetch.respond;
  env.fetch.respond = async (request) => {
    if (!request.url.includes('/api/')) return respond(request);
    const bearer = new Headers(request.init?.headers).get('authorization');
    // Reads run in parallel, so some still carry the token that was valid when they started.
    const accepted = moment === 'read' ? [old, env.ha.token] : [env.ha.token];
    if (!accepted.some((token) => bearer === `Bearer ${token}`)) return jsonResponse({}, 401);
    const response = await respond(request);
    const write = request.init?.method === 'POST';
    const written = env.fetch.requests.some((r) => r.init?.method === 'POST');
    if (moment === 'write' ? write : !write && written === (moment === 'verify')) {
      env.ha.token = 'new-access';
      options.now = now.add({ seconds: 100 });
    }
    return response;
  };
  const sent = (path: string) => env.fetch.requests.filter((r) => r.url.endsWith(path));
  const lockPath = join(env.home, 'hactl-lock.json');
  return {
    ...env,
    old,
    sent,
    lockPath,
    sync: (...args: string[]) => hactl(['sync', ...args], options)
  };
}

async function writeScripts(home: string) {
  for (const id of ['a', 'b'])
    // eslint-disable-next-line no-await-in-loop -- Two small files.
    await writeFile(join(home, 'scripts', `${id}.yaml`), `alias: ${id}\nsequence: []\n`);
}

test('sync push renews a session that expires between items', async () => {
  const { home, store, sent, sync } = await expiringSync('verify');
  await writeScripts(home);
  const result = await sync('push');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(store.configs.has('script:a') && store.configs.has('script:b'));
  assert.equal(sent('/auth/token').length, 1);
});

for (const [moment, failedAt, locked] of [
  ['write', 'a', undefined],
  ['verify', 'b', ['a']]
] as const)
  test(`a login revoked after the first ${moment} stops the push and reports what happened`, async () => {
    const { home, store, fetch, lockPath, sync } = await expiringSync(moment);
    await writeScripts(home);
    await writeFile(lockPath, JSON.stringify({ version: 1, items: {} }));
    const respond = fetch.respond;
    fetch.respond = (request) =>
      request.url.endsWith('/auth/token')
        ? jsonResponse({ error: 'invalid_grant' }, 400)
        : respond(request);
    const { stderr } = await sync('push');
    assert.ok(stderr.startsWith(`unauthorized: sync push failed at script "${failedAt}"`), stderr);
    assert.equal(/accepted by Home Assistant but not verified/.test(stderr), moment === 'write');
    assert.ok(store.configs.has('script:a'));
    assert.ok(!store.configs.has('script:b'));
    const { items } = JSON.parse(await readFile(lockPath, 'utf8')) as {
      items: { script?: object };
    };
    assert.deepEqual(items.script && Object.keys(items.script), locked);
  });

test('sync pull renews between items and redacts the old and the new token', async () => {
  const { home, store, old, sent, lockPath, sync } = await expiringSync('read');
  // More than are read at once, so the last ones start after the login expired.
  const ids = [...'abcdefghijkl'];
  const hash = '0'.repeat(64);
  await writeFile(
    lockPath,
    JSON.stringify({
      version: 1,
      items: { script: Object.fromEntries(ids.map((id) => [id, { hash }])) }
    })
  );
  for (const id of ids)
    store.configs.set(
      `script:${id}`,
      saveAsHa('script', id, { alias: `${old} new-access`, sequence: [] })
    );
  const result = await sync('pull', '--force');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(sent('/auth/token').length, 1);
  const pulled = await readFile(join(home, 'scripts', 'l.yaml'), 'utf8');
  assert.match(pulled, /alias: REDACTED REDACTED/);
});

test('parallel requests share one renewal, also when it rotates the refresh token', async () => {
  const env = await fixture(100_000);
  let time = now;
  const active = await resolveActiveContext(
    {
      env: {},
      cwd: env.home,
      homedir: env.home,
      keychain: env.keychain,
      scrubToken: () => {},
      fetch: env.fetch.fetch,
      now: () => time
    },
    'read'
  );
  env.fetch.respond = () =>
    jsonResponse({
      access_token: 'new-access',
      refresh_token: 'rotated',
      expires_in: 1800,
      token_type: 'Bearer'
    });
  time = now.add({ seconds: 100 });
  const tokens = await Promise.all([active.bearer(), active.bearer(), active.bearer()]);
  assert.deepEqual(
    tokens.map((token) => token.reveal()),
    ['new-access', 'new-access', 'new-access']
  );
  assert.equal(env.fetch.requests.length, 1);
});

test('an OAuth refusal never replays a write or retries authentication', async () => {
  const env = await fixture(100_000);
  await env.run('context', 'set', 'home', '--mode', 'read-write');
  env.ha.results['get_services'] = { light: { turn_on: {} } };
  env.fetch.respond = () => jsonResponse({}, 401);
  const result = await env.run('call', 'light.turn_on');
  assert.match(result.stderr, /^unauthorized:.*\nhint: .*login home`/);
  assert.deepEqual(
    env.fetch.requests.map((r) => r.url),
    ['https://ha.example/api/services/light/turn_on', 'https://ha.example/api/config']
  );
});
