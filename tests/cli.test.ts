import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import pkg from '../package.json' with { type: 'json' };
import { hactl, tempDir } from './helpers.ts';

test('a reader closing standard output early does not crash the process', async () => {
  const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
  const child = spawn(
    process.execPath,
    ['--import', path('../scripts/register-ark.ts'), path('../src/cli.ts'), '--help'],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  child.stdout.destroy();
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
  assert.deepEqual(await once(child, 'close'), [0, null]);
  assert.equal(stderr, '');
});

test('--version prints the package.json version and exits 0', async () => {
  const result = await hactl(['--version'], { home: await tempDir() });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, `${pkg.version}\n`);
  assert.equal(result.stderr, '');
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
    [['ctx', 'describe', 'a'], -5, /^usage_error: /],
    [['ctx', 'list', '--nope'], -4, /^usage_error: /, /hint: /],
    [['ctx', 'list', '--context', 'home-b'], -4, /^usage_error: /],
    [['ctx', 'set', 'a', '--install', 'nope'], -4, /^usage_error: /],
    [['ctx', 'set', 'a'], -4, /^usage_error: /],
    [['ctx', 'delete', 'Home_B'], -4, /^usage_error: invalid context name "Home_B"/],
    [['ctx', 'delete', 'nope'], 1, /^context_not_found: /, /hint: /]
  ] as const;
  await Promise.all(
    cases.map(async ([args, exitCode, diagnostic, hint]) => {
      const result = await hactl([...args], { home });
      const command = args.join(' ');
      assert.equal(result.exitCode, exitCode, command);
      assert.equal(result.stdout, '', command);
      assert.match(result.stderr, diagnostic, command);
      if (hint !== undefined) {
        assert.match(result.stderr, hint, command);
      }
    })
  );
});

test('apply help states the special write rules', async () => {
  const home = await tempDir();
  const result = await hactl(['apply', '--help'], { home });
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /orphaned/);
  assert.match(result.stdout, /restartRequired/);
  assert.match(result.stdout, /requireRestart/);
  const entry = await hactl(['apply', 'integration', '--help'], { home });
  assert.match(entry.stdout, /homeassistant\.reload_config_entry/);
  assert.match(result.stdout, /--if-hash/);
  assert.match(result.stdout, /--allow-unknown-refs/);
  assert.match(result.stdout, /config_invalid/);
  assert.match(result.stdout, /"errors"/);
  assert.match(result.stdout, /validate/);
});

test('an exception no command maps fails as internal_error with the issue-tracker hint', async () => {
  const home = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, 'contexts.json'),
    JSON.stringify({ contexts: [{ name: 'x', url: 'https://x', install: { type: 'haos' } }] })
  );
  await writeFile(join(folder, 'config.json'), JSON.stringify({ context: 'x' }));
  const keychain = {
    get: () => Promise.reject(new Error('totally unexpected')),
    has: () => Promise.resolve(false),
    set: () => Promise.resolve(),
    delete: () => Promise.resolve()
  };
  const result = await hactl(['check'], { home, keychain });
  assert.match(result.stderr, /^internal_error: /);
  assert.match(result.stderr, /github\.com\/houfio\/hactl\/issues/);
});
