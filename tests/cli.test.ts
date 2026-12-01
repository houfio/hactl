import assert from 'node:assert/strict';
import { test } from 'node:test';
import pkg from '../package.json' with { type: 'json' };
import { hactl, tempDir } from './helpers.ts';

test('--version prints the package.json version and exits 0', async () => {
  const result = await hactl(['--version'], { home: await tempDir() });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, `${pkg.version}\n`);
  assert.equal(result.stderr, '');
});

test('help lists only the ctx route map', async () => {
  const result = await hactl(['--help'], { home: await tempDir() });
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /ctx/);
  assert.doesNotMatch(result.stdout, /config/);
});

for (const args of [
  ['config', 'view'],
  ['ctx', 'describe', 'a'],
  ['ctx', 'current']
]) {
  test(`the removed \`${args.join(' ')}\` fails with usage_error`, async () => {
    const result = await hactl(args, { home: await tempDir() });
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^usage_error: /);
  });
}

test('an unknown flag fails with usage_error, a hint and empty stdout', async () => {
  const result = await hactl(['ctx', 'list', '--nope'], { home: await tempDir() });
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^usage_error: /);
  assert.match(result.stderr, /hint: /);
});

test('an unknown command fails with usage_error', async () => {
  const result = await hactl(['nope'], { home: await tempDir() });
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^usage_error: /);
});

test('a hactl error thrown by a command keeps its own code', async () => {
  const result = await hactl(['ctx', 'delete', 'nope'], { home: await tempDir() });
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^context_not_found: /);
  assert.match(result.stderr, /hint: /);
});

test("an invalid name argument reports the parser's usage_error", async () => {
  const result = await hactl(['ctx', 'delete', 'Home_B'], { home: await tempDir() });
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /^usage_error: invalid context name "Home_B"/);
});
