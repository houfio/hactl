import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { resolveActiveContext } from '../src/active.ts';
import {
  ContextNotFoundError,
  NoContextError,
  TokenMissingError,
  UsageError
} from '../src/errors.ts';
import type { Keychain } from '../src/keychain/index.ts';
import { FakeKeychain, tempDir } from './helpers.ts';

/** Any call fails, so a successful resolution proves the keychain was never touched. */
const forbiddenKeychain: Keychain = {
  get: () => Promise.reject(new Error('no keychain call expected')),
  has: () => Promise.reject(new Error('no keychain call expected')),
  set: () => Promise.reject(new Error('no keychain call expected')),
  delete: () => Promise.reject(new Error('no keychain call expected'))
};

/** A stub transport: resolution must fail before anything would be sent. */
class StubTransport {
  calls = 0;
  async send(): Promise<void> {
    this.calls += 1;
  }
}

async function setup(context?: string) {
  const home = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, 'contexts.json'),
    JSON.stringify({
      contexts: [{ name: 'home-b', url: 'https://ha.example', install: { type: 'haos' } }]
    })
  );
  if (context !== undefined) {
    await writeFile(join(folder, 'config.json'), JSON.stringify({ context }));
  }
  return { home, keychain: new FakeKeychain(), transport: new StubTransport() };
}

async function useHa(
  environment: Omit<Parameters<typeof resolveActiveContext>[0], 'process'>,
  transport: StubTransport
) {
  const active = await resolveActiveContext({
    ...environment,
    process: { scrubToken: () => {} }
  });
  await transport.send();
  return active;
}

test('returns the resolved context and its token', async () => {
  const { home, keychain, transport } = await setup('home-b');
  keychain.tokens.set('home-b', 'abc.def');
  const active = await useHa({ env: {}, cwd: home, homedir: home, keychain }, transport);
  assert.equal(active.context.name, 'home-b');
  assert.equal(active.token.reveal(), 'abc.def');
  assert.equal(transport.calls, 1);
});

test('no selection fails with no_context before any call', async () => {
  const { home, keychain, transport } = await setup();
  await assert.rejects(
    useHa({ env: {}, cwd: home, homedir: home, keychain }, transport),
    NoContextError
  );
  assert.equal(transport.calls, 0);
});

test('an undefined selection from a project file fails with context_not_found naming the file', async () => {
  const { home, keychain, transport } = await setup('home-b');
  const proj = await tempDir();
  await writeFile(join(proj, '.hactl.json'), JSON.stringify({ context: 'nope' }));
  await assert.rejects(
    useHa({ env: {}, cwd: proj, homedir: home, keychain }, transport),
    (error: unknown) => {
      assert.ok(error instanceof ContextNotFoundError);
      assert.ok(error.message.includes(join(proj, '.hactl.json')));
      return true;
    }
  );
  assert.equal(transport.calls, 0);
});

test('a missing token fails with token_missing naming ctx token-set and HACTL_TOKEN, before any call', async () => {
  const { home, keychain, transport } = await setup('home-b');
  await assert.rejects(
    useHa({ env: {}, cwd: home, homedir: home, keychain }, transport),
    (error: unknown) => {
      assert.ok(error instanceof TokenMissingError);
      assert.match(error.hint ?? '', /hactl ctx token-set home-b/);
      assert.match(error.hint ?? '', /HACTL_TOKEN/);
      return true;
    }
  );
  assert.equal(transport.calls, 0);
});

test('an undefined selection from the environment fails with context_not_found naming HACTL_CONTEXT', async () => {
  const { home, keychain, transport } = await setup();
  await assert.rejects(
    useHa({ env: { HACTL_CONTEXT: 'nope' }, cwd: home, homedir: home, keychain }, transport),
    (error: unknown) => {
      assert.ok(error instanceof ContextNotFoundError);
      assert.ok(error.message.includes('HACTL_CONTEXT'));
      return true;
    }
  );
  assert.equal(transport.calls, 0);
});

test('HACTL_TOKEN without HACTL_CONTEXT fails with usage_error before any load or call', async () => {
  const { home, transport } = await setup('home-b');
  await assert.rejects(
    useHa(
      { env: { HACTL_TOKEN: 'x.y' }, cwd: home, homedir: home, keychain: forbiddenKeychain },
      transport
    ),
    (error: unknown) => {
      assert.ok(error instanceof UsageError);
      assert.match(error.message, /HACTL_TOKEN.*HACTL_CONTEXT/);
      return true;
    }
  );
  assert.equal(transport.calls, 0);
});

test('HACTL_TOKEN is the token of the context HACTL_CONTEXT names, without a keychain call', async () => {
  const { home, transport } = await setup();
  const active = await useHa(
    {
      env: { HACTL_CONTEXT: 'home-b', HACTL_TOKEN: 'env-token\n' },
      cwd: home,
      homedir: home,
      keychain: forbiddenKeychain
    },
    transport
  );
  assert.equal(active.context.name, 'home-b');
  assert.equal(active.source, 'env');
  assert.equal(active.token.reveal(), 'env-token');
  assert.equal(transport.calls, 1);
});

test('the environment token wins over a stored one', async () => {
  const { home, keychain, transport } = await setup();
  keychain.tokens.set('home-b', 'stored');
  const active = await useHa(
    {
      env: { HACTL_CONTEXT: 'home-b', HACTL_TOKEN: 'env-token' },
      cwd: home,
      homedir: home,
      keychain
    },
    transport
  );
  assert.equal(active.token.reveal(), 'env-token');
  assert.equal(active.source, 'env');
});

test('a context from the environment without HACTL_TOKEN uses the stored token', async () => {
  const { home, keychain, transport } = await setup();
  keychain.tokens.set('home-b', 'stored');
  const active = await useHa(
    { env: { HACTL_CONTEXT: 'home-b' }, cwd: home, homedir: home, keychain },
    transport
  );
  assert.equal(active.token.reveal(), 'stored');
  assert.equal(active.source, 'keychain');
});
