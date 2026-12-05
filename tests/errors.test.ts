import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { inspect } from 'node:util';
import {
  ConfigDirMissingError,
  ConfigError,
  ConfigInvalidError,
  ContainerNotRunningError,
  NotFoundError,
  ContextNotFoundError,
  HaError,
  InstallMismatchError,
  KeychainUnavailableError,
  NoContextError,
  SshFailedError,
  SshNotConfiguredError,
  TimeoutError,
  TokenMissingError,
  UnauthorizedError,
  UnreachableError,
  UsageError
} from '../src/errors.ts';
import { Secret } from '../src/secret.ts';

const cases = [
  [ConfigError, 'config_error'],
  [ContextNotFoundError, 'context_not_found'],
  [NoContextError, 'no_context'],
  [TokenMissingError, 'token_missing'],
  [KeychainUnavailableError, 'keychain_unavailable'],
  [UsageError, 'usage_error'],
  [UnreachableError, 'unreachable'],
  [TimeoutError, 'timeout'],
  [UnauthorizedError, 'unauthorized'],
  [ConfigInvalidError, 'config_invalid'],
  [HaError, 'ha_error'],
  [SshNotConfiguredError, 'ssh_not_configured'],
  [SshFailedError, 'ssh_failed'],
  [InstallMismatchError, 'install_mismatch'],
  [ContainerNotRunningError, 'container_not_running'],
  [ConfigDirMissingError, 'config_dir_missing'],
  [NotFoundError, 'not_found']
] as const;

for (const [ErrorClass, code] of cases) {
  test(`${ErrorClass.name} has code ${code} and formats code, message and hint`, () => {
    const error = new ErrorClass('something broke', 'do this next');
    assert.equal(error.code, code);
    assert.equal(error.format(), `${code}: something broke\nhint: do this next`);
  });
}

test('an error without a hint formats as one line', () => {
  assert.equal(new UsageError('something broke').format(), 'usage_error: something broke');
});

test('Secret never shows its value', () => {
  const secret = new Secret('abc.def');
  assert.equal(String(secret), '<redacted>');
  assert.equal(`${secret}`, '<redacted>');
  assert.equal(JSON.stringify({ secret }), '{"secret":"<redacted>"}');
  assert.equal(inspect(secret), '<redacted>');
  assert.equal(inspect({ secret }).includes('abc.def'), false);
  assert.equal(secret.reveal(), 'abc.def');
});

test('no source file refers to "the user" or assumes who runs hactl', async () => {
  const root = new URL('../src/', import.meta.url).pathname;
  const files = (await readdir(root, { recursive: true })).filter((file) => file.endsWith('.ts'));
  const sources = await Promise.all(files.map((file) => readFile(join(root, file), 'utf8')));
  sources.forEach((source, index) =>
    assert.doesNotMatch(source, /the user|yourself|try again/i, files[index])
  );
});
