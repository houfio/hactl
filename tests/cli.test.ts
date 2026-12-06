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
test('command failures preserve exit codes, diagnostics and applicable hints', async () => {
  const home = await tempDir();
  const cases = [
    [['nope'], -5, /^usage_error: /],
    [['config', 'view'], undefined, /^usage_error: /],
    [['ctx', 'describe', 'a'], undefined, /^usage_error: /],
    [['ctx', 'current'], undefined, /^usage_error: /],
    [['ctx', 'list', '--nope'], -4, /^usage_error: /, /hint: /],
    [['ctx', 'set', 'a', '--install', 'nope'], -4, /^usage_error: /],
    [['ctx', 'set', 'a'], -4, /^usage_error: /],
    [['ctx', 'delete', 'Home_B'], -4, /^usage_error: invalid context name "Home_B"/],
    [['ctx', 'delete', 'nope'], 1, /^context_not_found: /, /hint: /]
  ] as const;
  await Promise.all(
    cases.map(async ([args, exitCode, diagnostic, hint]) => {
      const result = await hactl([...args], { home });
      const command = args.join(' ');
      if (exitCode === undefined) {
        assert.notEqual(result.exitCode, 0, command);
      } else {
        assert.equal(result.exitCode, exitCode, command);
      }
      assert.equal(result.stdout, '', command);
      assert.match(result.stderr, diagnostic, command);
      if (hint !== undefined) {
        assert.match(result.stderr, hint, command);
      }
    })
  );
});
