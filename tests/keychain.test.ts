import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { KeychainUnavailableError, UsageError } from '../src/errors.ts';
import { createKeychain } from '../src/keychain/index.ts';
import { Secret } from '../src/secret.ts';
import { fakeTool, tempDir } from './helpers.ts';

const token = 'eyJhbGciOiJIUzI1NiJ9.eyJpc3MiOiJ4In0.c2lnbmF0dXJl';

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
  test(`${platform}: set, get and delete through \`${tool}\`; the token never appears in its arguments`, async () => {
    const { keychain, store } = await setup(platform, tool, script);
    assert.equal(await keychain.get('home'), undefined);
    await keychain.set('home', new Secret(token));
    assert.equal((await keychain.get('home'))?.reveal(), token);
    await keychain.delete('home');
    assert.equal(await keychain.get('home'), undefined);
    await keychain.delete('home');
    const log = await readFile(join(store, 'args.log'), 'utf8');
    assert.equal(log.includes(token), false);
    assert.match(log, /hactl/);
  });
}

for (const [platform, tool, script] of [
  ['darwin', 'security', fakeSecurity],
  ['linux', 'secret-tool', fakeSecretTool]
] as const) {
  test(`${platform}: has reports whether a token is stored, returning no value`, async () => {
    const { keychain } = await setup(platform, tool, script);
    assert.equal(await keychain.has('home'), false);
    await keychain.set('home', new Secret(token));
    assert.equal(await keychain.has('home'), true);
  });
}

test('darwin: has asks `security` without -w, so the token is not printed', async () => {
  const { keychain, store } = await setup('darwin', 'security', fakeSecurity);
  await keychain.has('home');
  const log = await readFile(join(store, 'args.log'), 'utf8');
  assert.equal(log.trim(), 'find-generic-password -s hactl -a home');
});

test('has on a failing tool surfaces as keychain_unavailable', async () => {
  const { keychain } = await setup('darwin', 'security', `echo "keychain is locked" >&2; exit 51`);
  await assert.rejects(keychain.has('home'), KeychainUnavailableError);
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

test('an empty PATH fails with keychain_unavailable', async () => {
  await assert.rejects(createKeychain('darwin', {}).get('home'), KeychainUnavailableError);
});

test('an unsupported platform fails with keychain_unavailable', async () => {
  await assert.rejects(
    createKeychain('win32', { PATH: '/usr/bin' }).get('home'),
    /not supported on win32/
  );
});

test('a failing tool surfaces as keychain_unavailable', async () => {
  const { keychain } = await setup('darwin', 'security', `echo "keychain is locked" >&2; exit 51`);
  await assert.rejects(keychain.get('home'), /locked/);
});

for (const [platform, tool] of [
  ['darwin', 'security'],
  ['linux', 'secret-tool']
] as const) {
  test(`${tool} failures redact the token even when it has no recognizable shape`, async () => {
    const { keychain } = await setup(
      platform,
      tool,
      '/bin/cat >/dev/null; echo "cannot store value fictional-token-value" >&2; exit 51'
    );
    await assert.rejects(keychain.set('home', new Secret('fictional-token-value')), {
      code: 'keychain_unavailable',
      message: /cannot store value REDACTED/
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
