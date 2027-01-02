import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { browserLogin } from '../../src/local/browser.ts';
import { readTokenInput } from '../../src/local/token-input.ts';
import { jsonResponse } from './fake-ha.ts';
import { FakeFetch, hactl, setup } from './helpers.ts';

const context = {
  name: 'example',
  url: 'http://127.0.0.1:4567/proxy/',
  mode: 'read-only' as const
};
const deps = { onInterrupt: () => () => {}, scrubToken: () => {}, fetch: new FakeFetch().fetch };

test('hidden prompt restores terminal mode without echoing and pipes read to EOF', async () => {
  const modes: boolean[] = [];
  const terminal = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: (mode: boolean) => modes.push(mode)
  });
  let out = '';
  const prompt = { write: (line: string) => (out += line) };
  const input = readTokenInput(terminal, prompt);
  terminal.write('secret\r');
  assert.equal(await input, 'secret');
  assert.deepEqual(modes, [true, false]);
  assert.doesNotMatch(out, /secret/);
  const pipe = new PassThrough();
  pipe.end('token\n');
  assert.equal(await readTokenInput(pipe, prompt), 'token\n');
});

test('manual verification ignores environment credentials and does not replace a working login on failure', async () => {
  const env = await setup({ mode: 'read-only' });
  const args = ['context', 'login', 'home', '--token'];
  const run = () =>
    hactl(args, {
      ...env,
      tokenInput: 'wrong-token',
      env: { HACTL_CONTEXT: 'home', HACTL_TOKEN: env.ha.token }
    });
  const ws = await run();
  assert.match(ws.stderr, /^unauthorized:.*\n.*login home --token/);
  assert.equal(env.keychain.tokens.get('home'), env.ha.token);
  env.fetch.respond = () => jsonResponse({}, 401);
  const http = await run();
  assert.match(http.stderr, /^unauthorized:.*\n.*login home --token/);
  assert.equal(env.keychain.tokens.get('home'), env.ha.token);
  assert.equal(env.ha.urls.length, 1);
  assert.deepEqual(env.ssh.calls, []);
});

test('a login cannot overwrite credentials changed during verification', async () => {
  const env = await setup();
  env.fetch.respond = () => {
    env.keychain.tokens.set('home', 'winner');
    return jsonResponse({ state: 'RUNNING', version: '1', components: [] });
  };
  const result = await hactl(['context', 'login', 'home', '--token'], {
    ...env,
    tokenInput: env.ha.token
  });
  assert.match(result.stderr, /^conflict:/);
  assert.equal(env.keychain.tokens.get('home'), 'winner');
});

test('no token-set alias and no secret values on the command line', async () => {
  const env = await setup();
  const removed = await env.run(['context', 'token-set', 'home']);
  assert.equal(removed.exitCode, 251);
  const misplaced = await env.run(['context', 'login', '--token', 'private.value']);
  assert.match(misplaced.stderr, /^usage_error:/);
  assert.doesNotMatch(misplaced.stderr, /private/);
  const invalid = await Promise.all(
    [['--token=private'], ['--token', 'private']].map((flags) =>
      env.run(['context', 'login', 'home', ...flags])
    )
  );
  for (const result of invalid) {
    assert.match(result.stderr, /^usage_error:/);
    assert.doesNotMatch(result.stderr, /private/);
  }
});

function callback(url: string) {
  const auth = new URL(url);
  const redirect = new URL(String(auth.searchParams.get('redirect_uri')));
  redirect.searchParams.set('state', String(auth.searchParams.get('state')));
  redirect.searchParams.set('code', 'example-code');
  return redirect;
}

test('failed web socket verification revokes only the candidate grant', async () => {
  const env = await setup({ mode: 'read-only' });
  const original = env.ha.token;
  const normal = env.fetch.respond;
  env.fetch.respond = (req) => {
    if (req.url.endsWith('/auth/token'))
      return jsonResponse({
        access_token: 'bad-candidate',
        refresh_token: 'unused',
        token_type: 'Bearer',
        expires_in: 1800
      });
    if (req.url.endsWith('/auth/revoke')) return new Response('');
    return normal(req);
  };
  const result = await hactl(['context', 'login', 'home'], {
    ...env,
    openBrowser: async (url) => {
      await fetch(callback(url));
    }
  });
  assert.match(result.stderr, /^unauthorized:.*\n.*login home`/);
  assert.equal(env.keychain.tokens.get('home'), original);
  const revoked = env.fetch.requests.at(-1);
  assert.equal(revoked?.url, 'https://ha.example/auth/revoke');
  assert.equal(new URLSearchParams(String(revoked.init?.body)).get('token'), 'unused');
});

test('a lock cleanup error after login does not revoke the committed session', async () => {
  const env = await setup();
  const respond = env.fetch.respond;
  env.fetch.respond = (req) =>
    req.url.endsWith('/auth/token')
      ? jsonResponse({
          access_token: env.ha.token,
          refresh_token: 'fresh',
          token_type: 'Bearer',
          expires_in: 1800
        })
      : respond(req);
  const store = env.keychain.set;
  env.keychain.set = async (name, credential) => {
    await store(name, credential);
    const lock = join(env.home, '.cache', 'hactl', 'accounts', `${name}.lock`);
    await rename(lock, `${lock}.old`);
    await mkdir(lock);
  };
  const result = await hactl(['context', 'login', 'home'], {
    ...env,
    openBrowser: async (url) => {
      await fetch(callback(url));
    }
  });
  assert.match(result.stderr, /^keychain_unavailable: cannot release/);
  assert.equal(
    env.fetch.requests.some((req) => req.url.endsWith('/auth/revoke')),
    false
  );
  assert.match((await env.run(['context', 'list'])).stdout, /"oauth"/);
});

test('only a valid loopback response exchanges an S256 grant at the configured origin and prefix', async () => {
  const transport = new FakeFetch();
  transport.respond = () =>
    jsonResponse({
      access_token: 'access',
      refresh_token: 'refresh',
      token_type: 'Bearer',
      expires_in: 1800
    });
  const attempts: number[] = [];
  let auth = new URL(context.url);
  const result = await browserLogin(context, {
    ...deps,
    fetch: transport.fetch,
    openBrowser: async (url) => {
      auth = new URL(url);
      const target = callback(url);
      const wrong = new URL(target);
      wrong.searchParams.set('state', 'wrong');
      attempts.push((await fetch(wrong)).status);
      attempts.push((await fetch(`${target.href}&code=duplicate`)).status);
      attempts.push((await fetch(target, { method: 'POST' })).status);
      await fetch(target);
    }
  });
  assert.deepEqual(attempts, [400, 400, 400]);
  assert.equal(auth.origin + auth.pathname, context.url + 'auth/authorize');
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(transport.requests.length, 1);
  const [request] = transport.requests;
  assert.equal(request?.url, context.url + 'auth/token');
  assert.equal(request.init?.redirect, 'error');
  const body = new URLSearchParams(String(request.init.body));
  assert.equal(body.get('client_id'), result.clientId);
  assert.equal(body.get('code'), 'example-code');
  assert.equal(
    createHash('sha256')
      .update(String(body.get('code_verifier')))
      .digest('base64url'),
    auth.searchParams.get('code_challenge')
  );
  await assert.rejects(fetch(callback(auth.href)));
});

for (const action of ['deny', 'cancel', 'timeout', 'unavailable']) {
  test(`browser ${action} closes the listener without exchanging a code`, async () => {
    let interrupt = () => {};
    let target = new URL(context.url);
    const login = browserLogin(
      context,
      {
        ...deps,
        onInterrupt(fn) {
          interrupt = fn;
          return () => {};
        },
        openBrowser: async (url) => {
          target = callback(url);
          if (action === 'cancel') interrupt();
          if (action === 'unavailable') throw new Error('details must not escape');
          if (action === 'deny') {
            target.searchParams.delete('code');
            target.searchParams.set('error', 'access_denied');
            await fetch(target);
          }
        }
      },
      action === 'timeout' ? 30 : 3000
    );
    await assert.rejects(login, {
      code:
        action === 'timeout'
          ? 'timeout'
          : action === 'unavailable'
            ? 'config_error'
            : 'unauthorized'
    });
    await assert.rejects(fetch(target));
  });
}
