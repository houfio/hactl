import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { type } from 'arktype';
import type { ActiveContext } from '../src/active.ts';
import type { ContextDefinition } from '../src/contexts.ts';
import { HaError, UnauthorizedError, UnreachableError } from '../src/errors.ts';
import { getConfig, haConfig } from '../src/ha.ts';
import { Secret } from '../src/secret.ts';
import { FakeFetch, jsonResponse } from './helpers.ts';

const fixture: unknown = JSON.parse(
  await readFile(new URL('fixtures/api-config.json', import.meta.url), 'utf8')
);
const token = new Secret('abc.def.ghi');
const context = (url = 'https://ha.example'): ContextDefinition => ({
  name: 'home-b',
  url,
  install: { type: 'haos' }
});
const active = (url?: string, source: ActiveContext['source'] = 'keychain'): ActiveContext => ({
  context: context(url),
  token,
  source
});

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
    assert.match(error.hint ?? '', /HACTL_TOKEN.*rejected/);
    assert.equal((error.hint ?? '').includes('token-set'), false);
    return true;
  });
});

test('the /api/config schema accepts a real response and keeps only what hactl reads', () => {
  const parsed = haConfig(fixture);
  assert.equal(parsed instanceof type.errors, false);
  assert.equal((parsed as { version: string }).version, '2026.11.3');
});

test('the /api/config schema rejects a body without version', () => {
  const { version: _, ...rest } = fixture as Record<string, unknown>;
  assert.equal(haConfig(rest) instanceof type.errors, true);
});
