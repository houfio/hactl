import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from 'node:util';
import {
  ConfigDirMissingError,
  ConfigError,
  ContainerNotRunningError,
  ContextNotFoundError,
  HaError,
  InstallMismatchError,
  KeychainUnavailableError,
  NoContextError,
  SshFailedError,
  SshNotConfiguredError,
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
  [UnauthorizedError, 'unauthorized'],
  [HaError, 'ha_error'],
  [SshNotConfiguredError, 'ssh_not_configured'],
  [SshFailedError, 'ssh_failed'],
  [InstallMismatchError, 'install_mismatch'],
  [ContainerNotRunningError, 'container_not_running'],
  [ConfigDirMissingError, 'config_dir_missing']
] as const;

for (const [ErrorClass, code] of cases) {
  test(`${ErrorClass.name} has code ${code} and formats code, message and hint`, () => {
    const error = new ErrorClass('something broke', 'do this next');
    assert.equal(error.code, code);
    assert.equal(error.format(), `${code}: something broke\nhint: do this next`);
  });
}

test('Secret never shows its value', () => {
  const secret = new Secret('abc.def');
  assert.equal(String(secret), '<redacted>');
  assert.equal(`${secret}`, '<redacted>');
  assert.equal(JSON.stringify({ secret }), '{"secret":"<redacted>"}');
  assert.equal(inspect(secret), '<redacted>');
  assert.equal(inspect({ secret }).includes('abc.def'), false);
  assert.equal(secret.reveal(), 'abc.def');
});
