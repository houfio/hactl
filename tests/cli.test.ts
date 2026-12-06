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
  const commands = result.stdout.slice(result.stdout.indexOf('COMMANDS'));
  const listed = [...commands.matchAll(/^ {2}(\S+)/gm)].map((match) => match[1]);
  assert.ok(listed.includes('ctx'));
  assert.equal(listed.includes('config'), false);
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

test('a parsing error redacts recognizable credentials in invalid input', async () => {
  const result = await hactl(['ctx', 'delete', 'eyJmock.token.signature'], {
    home: await tempDir()
  });
  assert.equal(result.exitCode, -4);
  assert.match(result.stderr, /^usage_error: invalid context name "REDACTED"/);
  assert.match(result.stderr, /\nhint: Start with a lowercase letter or digit/);
  assert.doesNotMatch(result.stderr, /eyJmock/);
});

test('a credential-like context name does not hide the field that failed validation', async () => {
  const result = await hactl(
    ['ctx', 'set', 'secret-lab', '--url', 'invalid', '--install', 'haos'],
    {
      home: await tempDir()
    }
  );
  assert.equal(result.exitCode, -4);
  assert.match(result.stderr, /^usage_error: invalid context "secret-lab": url must be /);
});

// The test process keeps stricli's negative codes; a shell sees -4 as 252 and -5 as 251.
test('usage_error exits with a stricli code, and other failures with 1', async () => {
  const home = await tempDir();
  const cases = [
    [['nope'], -5],
    [['ctx', 'list', '--nope'], -4],
    [['ctx', 'set', 'a', '--install', 'nope'], -4],
    [['ctx', 'set', 'a'], -4],
    [['ctx', 'delete', 'Home_B'], -4],
    [['ctx', 'delete', 'nope'], 1]
  ] as const;
  await Promise.all(
    cases.map(async ([args, exitCode]) => {
      assert.equal((await hactl([...args], { home })).exitCode, exitCode, args.join(' '));
    })
  );
});
