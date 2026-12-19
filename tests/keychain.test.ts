import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { KeychainUnavailableError, UsageError } from '../src/core/errors.ts';
import {
  checkDestination,
  decodeCredential,
  encodeCredential,
  manualToken,
  type Session
} from '../src/local/credential.ts';
import { tokenState } from '../src/local/entry.ts';
import { withAccount } from '../src/local/keychain/guard.ts';
import { createKeychain } from '../src/local/keychain/index.ts';
import { Secret } from '../src/local/secret.ts';
import { fakeTool, tempDir } from './helpers.ts';

const token = 'eyJhbGciOiJIUzI1NiJ9.eyJpc3MiOiJ4In0.c2lnbmF0dXJl';

test('credential writers wait for an interrupted owner and then see the replacement', async () => {
  const home = await tempDir();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let saved = 'old';
  const replace = withAccount(home, 'example', async () => {
    started.resolve();
    await release.promise;
    saved = 'replacement';
    throw new Error('interrupted');
  });
  await started.promise;
  const remove = withAccount(home, 'example', async () => {
    assert.equal(saved, 'replacement');
    saved = '';
  });
  await withAccount(home, 'other', async () => {
    assert.equal(saved, 'old');
  });
  release.resolve();
  await assert.rejects(replace, /interrupted/);
  await remove;
  assert.equal(saved, '');
});
const session: Session = {
  type: 'oauth',
  url: 'https://ha.example/ha',
  clientId: 'http://127.0.0.1:54321/hactl',
  token: new Secret(token),
  refresh: new Secret('opaque+/='),
  expiresAt: 1800000000000
};

test('reserved records fail closed and grants are bound to the normalized URL', () => {
  assert.equal(decodeCredential(new Secret(token)).type, 'token');
  assert.throws(() => manualToken(encodeCredential(session).reveal()), UsageError);
  for (const raw of ['hactl.oauth.2.invalid', 'hactl.oauth.1.e30', 'hactl.oauth.1.invalid']) {
    assert.throws(() => decodeCredential(new Secret(raw)), { code: 'config_error' });
  }
  const profile = { name: 'home', mode: 'read-only' as const, url: session.url + '/' };
  checkDestination(session, profile);
  assert.throws(() => checkDestination(session, { ...profile, url: 'https://ha.example' }), {
    code: 'unauthorized'
  });
});

/** Fake `security`: stores items as files in $STORE, logs every argument list to $STORE/args.log. */
const fakeSecurity = `
echo "$@" >> "$STORE/args.log"
case "$1" in
  -i)
    read -r cmd u s service a account w value
    printf %s "$value" > "$STORE/$account" ;;
  find-generic-password)
    [ -f "$STORE/$5" ] || exit 44
    /bin/cat "$STORE/$5"; echo ;;
  delete-generic-password)
    [ -f "$STORE/$5" ] || exit 44
    /bin/rm "$STORE/$5" ;;
esac
`;

/** Fake `secret-tool`: same idea, with the token read from stdin on store. */
const fakeSecretTool = `
echo "$@" >> "$STORE/args.log"
case "$1" in
  store) /bin/cat > "$STORE/$7" ;;
  lookup) [ -f "$STORE/$5" ] || exit 1; /bin/cat "$STORE/$5" ;;
  clear) /bin/rm -f "$STORE/$5" ;;
esac
`;

async function setup(platform: NodeJS.Platform, tool: string, script: string) {
  const store = await tempDir();
  const bin = await fakeTool(tool, script);
  const keychain = createKeychain(platform, { PATH: bin, STORE: store });
  return { keychain, store };
}

for (const [platform, tool, script] of [
  ['darwin', 'security', fakeSecurity],
  ['linux', 'secret-tool', fakeSecretTool]
] as const) {
  test(`${platform}: token lifecycle through \`${tool}\` keeps the token out of arguments`, async () => {
    const { keychain, store } = await setup(platform, tool, script);
    assert.equal(await keychain.has('home'), false);
    if (platform === 'darwin') {
      const lookup = await readFile(join(store, 'args.log'), 'utf8');
      assert.equal(lookup.trim(), 'find-generic-password -s hactl -a home');
    }
    assert.equal(await keychain.get('home'), undefined);
    await keychain.set('home', new Secret(token));
    assert.equal(await keychain.has('home'), true);
    assert.equal((await keychain.get('home'))?.reveal(), token);
    const encoded = encodeCredential(session);
    await keychain.set('home', encoded);
    assert.deepEqual(await tokenState(keychain, {}, 'home'), { token: 'set', auth: 'oauth' });
    const raw = await keychain.get('home');
    assert.ok(raw);
    const saved = decodeCredential(raw);
    assert.equal(saved.type, 'oauth');
    assert.equal(saved.token.reveal(), token);
    assert.equal(saved.refresh.reveal(), session.refresh.reveal());
    assert.equal(saved.expiresAt, session.expiresAt);
    await keychain.delete('home');
    assert.equal(await keychain.get('home'), undefined);
    await keychain.delete('home');
    const log = await readFile(join(store, 'args.log'), 'utf8');
    assert.equal(log.includes(token), false);
    assert.equal(log.includes(encoded.reveal()), false);
    assert.match(log, /hactl/);
  });
}

test('has and get surface a failed lookup as keychain_unavailable', async () => {
  const { keychain } = await setup('darwin', 'security', `echo "keychain is locked" >&2; exit 51`);
  await assert.rejects(keychain.has('home'), KeychainUnavailableError);
  await assert.rejects(keychain.get('home'), /locked/);
});

test("darwin: tokens with characters outside a JWT's are rejected before reaching `security`", async () => {
  const { keychain, store } = await setup('darwin', 'security', fakeSecurity);
  await assert.rejects(keychain.set('home', new Secret('abc def\nrm -rf')), UsageError);
  await assert.rejects(readFile(join(store, 'args.log'), 'utf8'), /ENOENT/);
});

test('a missing tool fails with keychain_unavailable naming it', async () => {
  const keychain = createKeychain('linux', { PATH: await tempDir() });
  await assert.rejects(keychain.set('home', new Secret(token)), (error: unknown) => {
    assert.ok(error instanceof KeychainUnavailableError);
    assert.match(error.message, /secret-tool/);
    assert.match(
      error.hint ?? '',
      /set HACTL_CONTEXT and HACTL_TOKEN to authenticate without it\./
    );
    return true;
  });
});

test('an unsupported platform fails with keychain_unavailable', async () => {
  await assert.rejects(
    createKeychain('win32', { PATH: '/usr/bin' }).get('home'),
    /not supported on win32/
  );
});

for (const [platform, tool] of [
  ['darwin', 'security'],
  ['linux', 'secret-tool']
] as const) {
  test(`${tool} failures never surface echoed secrets`, async () => {
    const { keychain } = await setup(
      platform,
      tool,
      '/bin/cat >/dev/null; echo "cannot store value fictional-token-value" >&2; exit 51'
    );
    await assert.rejects(keychain.set('home', new Secret('fictional-token-value')), {
      code: 'keychain_unavailable',
      message: /^(?!.*fictional-token-value).*store the token/
    });
  });
}

test('a keychain tool that exits before accepting token input reports keychain_unavailable', async () => {
  const { keychain } = await setup('linux', 'secret-tool', 'exit 0');
  await assert.rejects(keychain.set('home', new Secret('a'.repeat(4 * 1024 * 1024))), {
    name: 'Error',
    code: 'keychain_unavailable',
    message: /could not write/
  });
});
