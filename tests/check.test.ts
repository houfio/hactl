import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { FakeFetch, FakeKeychain, hactl, jsonResponse, tempDir } from './helpers.ts';

const apiConfig = JSON.parse(
  await readFile(new URL('fixtures/api-config.json', import.meta.url), 'utf8')
) as { components: string[] };
const withConfig = { ...apiConfig, components: [...apiConfig.components, 'config'] };

/** A home whose active context `home` has a token; `respond` answers both requests. */
async function setup(env: Readonly<Record<string, string>> = {}) {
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
  keychain.tokens.set('home', 'abc.def.ghi');
  const fetch = new FakeFetch();
  const check = (...args: string[]) => hactl(['check', ...args], { home, keychain, fetch, env });
  const valid = (body: unknown = { result: 'valid', errors: null, warnings: null }) => {
    fetch.respond = (request) =>
      request.url.endsWith('/api/config') ? jsonResponse(withConfig) : jsonResponse(body);
  };
  return { check, fetch, valid };
}

test('an unexpected argument is a usage_error without connecting', async () => {
  const { check, fetch } = await setup();
  const result = await check('automation');
  assert.match(result.stderr, /^usage_error: /);
  assert.equal(result.stdout, '');
  assert.equal(fetch.requests.length, 0);
});

test('a valid configuration prints {"valid": true} and the check is a POST', async () => {
  const { check, fetch, valid } = await setup();
  valid();
  const result = await check();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { valid: true });
  assert.equal(fetch.requests.length, 2);
  const post = fetch.requests[1];
  assert.equal(post?.url, 'https://ha.example/api/config/core/check_config');
  assert.equal(post?.init?.method, 'POST');
  assert.deepEqual(post?.init?.headers, { Authorization: 'Bearer abc.def.ghi' });
});

test('a valid configuration with warnings prints them redacted', async () => {
  const { check, valid } = await setup();
  valid({
    result: 'valid',
    errors: null,
    warnings: 'Home Assistant Yellow: uses_board password=hunter2 abc.def.ghi'
  });
  const result = await check();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    valid: true,
    warnings: 'Home Assistant Yellow: uses_board password=REDACTED REDACTED'
  });
});

test('an invalid configuration is config_invalid, redacted, with empty stdout', async () => {
  const { check, valid } = await setup();
  valid({
    result: 'invalid',
    errors: 'bad config: password=hunter2 and abc.def.ghi',
    warnings: null
  });
  const result = await check();
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr.includes('hunter2'), false);
  assert.equal(result.stderr.includes('abc.def.ghi'), false);
  assert.match(
    result.stderr,
    /^config_invalid: the configuration is not valid: bad config: password=REDACTED and REDACTED\n/
  );
  assert.match(result.stderr, /hint: Fix the YAML configuration and run `hactl check` again\./);
});

test('a non-admin token gets ha_error for a 401 on the check itself', async () => {
  const { check, fetch } = await setup();
  fetch.respond = (request) =>
    request.url.endsWith('/api/config')
      ? jsonResponse(withConfig)
      : new Response('', { status: 401 });
  const result = await check();
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^ha_error: .*admin/);
  assert.match(result.stderr, /hint: Store an admin token with `hactl ctx token-set home`/);
});

test('a non-admin environment token gets a hint to change HACTL_TOKEN', async () => {
  const { check, fetch } = await setup({ HACTL_CONTEXT: 'home', HACTL_TOKEN: 'non.admin.token' });
  fetch.respond = (request) =>
    request.url.endsWith('/api/config')
      ? jsonResponse(withConfig)
      : new Response('', { status: 401 });
  const result = await check();
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^ha_error: .*admin/);
  assert.match(result.stderr, /hint: Set HACTL_TOKEN to a long-lived access token/);
});

test('a token rejected by /api/config is unauthorized', async () => {
  const { check, fetch } = await setup();
  fetch.respond = () => new Response('', { status: 401 });
  const result = await check();
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^unauthorized: /);
  assert.match(result.stderr, /hint: Store a new token with `hactl ctx token-set home`\./);
});

test('an instance without the config component fails without sending the check', async () => {
  const { check, fetch } = await setup();
  fetch.respond = () => jsonResponse(apiConfig);
  const result = await check();
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^ha_error: .*`config`/);
  assert.equal(fetch.requests.length, 1);
});

test('a check without an answer within 60 seconds is a timeout', async () => {
  const { check, fetch } = await setup();
  fetch.respond = (request) => {
    if (request.url.endsWith('/api/config')) {
      return jsonResponse(withConfig);
    }
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  };
  const result = await check();
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^timeout: .*check_config.*60 seconds/);
});

test('a check answer that is not HA-shaped is a ha_error', async () => {
  const { check, valid } = await setup();
  valid({ hello: 1 });
  const result = await check();
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^ha_error: .*did not answer like Home Assistant/);
});
