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
    [['config', 'view'], undefined, /^usage_error: /],
    [['ctx', 'describe', 'a'], undefined, /^usage_error: /],
    [['ctx', 'current'], undefined, /^usage_error: /],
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

test('sync help documents the layout, the lock and the push caveats', async () => {
  const home = await tempDir();
  /* eslint-disable no-await-in-loop -- Each case checks a different command's help. */
  for (const args of [
    ['sync', '--help'],
    ['sync', 'pull', '--help'],
    ['sync', 'push', '--help']
  ]) {
    const result = await hactl(args, { home });
    const command = args.join(' ');
    assert.equal(result.exitCode, 0, command);
    if (args.length === 2) {
      assert.match(result.stdout, /automations\/<id>\.yaml/, command);
      assert.match(result.stdout, /custom_components\/<domain>/, command);
    } else {
      assert.match(result.stdout, /hactl sync --help/, command);
    }
    assert.match(result.stdout, /hactl-lock\.json/, command);
    assert.match(result.stdout, /!secret/, command);
    assert.match(result.stdout, /webhook/, command);
    assert.match(result.stdout, /\.hactl\.json/, command);
  }
  /* eslint-enable no-await-in-loop */
  const push = await hactl(['sync', 'push', '--help'], { home });
  assert.equal(push.exitCode, 0);
  assert.match(push.stdout, /git diff/);
  assert.match(push.stdout, /dry-run/);
  assert.match(push.stdout, /"errors"/);
  assert.match(push.stdout, /validation/);
  assert.match(
    push.stdout,
    /floors, labels, areas, helpers, scripts, scenes, automations,\s*devices, entities, dashboards, components/
  );
  const overview = await hactl(['sync', '--help'], { home });
  for (const page of [overview, push]) {
    assert.match(page.stdout, /unlocked file can take ownership/);
    assert.match(page.stdout.replace(/\s+/g, ' '), /missing locked file can delete/);
    assert.ok(
      page.stdout.indexOf('  hactl sync push --dry-run') <
        page.stdout.indexOf('  hactl sync push\n')
    );
  }
  assert.match(overview.stdout, /never invokes Git/);
  const pull = await hactl(['sync', 'pull', '--help'], { home });
  assert.match(pull.stdout, /changes only\s+this machine/);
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

test('hactl ctx alone prints the ctx help and exits 0', async () => {
  const result = await hactl(['ctx'], { home: await tempDir() });
  assert.equal(result.exitCode, 0);
  for (const sub of ['set', 'list', 'use', 'delete', 'token-set', 'verify']) {
    assert.match(result.stdout, new RegExp(`ctx ${sub}\\b`), `missing ${sub}`);
  }
});

test('root help classifies read-only, local and instance-changing commands', async () => {
  const result = await hactl(['--help'], { home: await tempDir() });
  assert.equal(result.exitCode, 0);
  for (const read of ['overview', 'search', 'watch']) {
    assert.match(result.stdout, new RegExp(`\\b${read}\\b`));
  }
  for (const changer of ['call', 'restart', 'apply']) {
    assert.match(result.stdout, new RegExp(`\\b${changer}\\b`));
  }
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
