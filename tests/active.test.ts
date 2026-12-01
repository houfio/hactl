import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { resolveActiveContext, resolveNamedContext } from '../src/active.ts';
import { ContextNotFoundError, NoContextError, TokenMissingError } from '../src/errors.ts';
import { FakeKeychain, tempDir } from './helpers.ts';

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
  environment: Parameters<typeof resolveActiveContext>[0],
  transport: StubTransport
) {
  const active = await resolveActiveContext(environment);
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

test('a missing token fails with token_missing naming ctx token-set, before any call', async () => {
  const { home, keychain, transport } = await setup('home-b');
  await assert.rejects(
    useHa({ env: {}, cwd: home, homedir: home, keychain }, transport),
    (error: unknown) => {
      assert.ok(error instanceof TokenMissingError);
      assert.match(error.hint ?? '', /hactl ctx token-set home-b/);
      return true;
    }
  );
  assert.equal(transport.calls, 0);
});

test('a named context without a token fails with token_missing', async () => {
  const { home, keychain } = await setup('home-b');
  await assert.rejects(
    resolveNamedContext({ env: {}, cwd: home, homedir: home, keychain }, 'home-b'),
    (error: unknown) => {
      assert.ok(error instanceof TokenMissingError);
      assert.match(error.hint ?? '', /hactl ctx token-set home-b/);
      return true;
    }
  );
});

test('a named context resolves regardless of the selection', async () => {
  const { home, keychain } = await setup();
  keychain.tokens.set('home-b', 'abc.def');
  const active = await resolveNamedContext(
    { env: {}, cwd: home, homedir: home, keychain },
    'home-b'
  );
  assert.equal(active.context.name, 'home-b');
});
