import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { formatError } from '../src/cli/diagnostics.ts';
import { ConfigError, UsageError } from '../src/core/errors.ts';
import { Secret } from '../src/local/secret.ts';

test('an error formats as code: message plus a hint line', () => {
  const error = new ConfigError('something broke', 'do this next');
  assert.equal(error.code, 'config_error');
  assert.equal(formatError(error), 'config_error: something broke\nhint: do this next');
});

test('an error without a hint formats as one line', () => {
  assert.equal(formatError(new UsageError('something broke')), 'usage_error: something broke');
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
