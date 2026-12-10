import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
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

test('sync help explains where baselines live and how to recover them', async () => {
  const home = await tempDir();
  /* eslint-disable no-await-in-loop -- Each case checks a different command's help. */
  for (const args of [
    ['sync', '--help'],
    ['sync', 'enroll', '--help'],
    ['sync', 'plan', '--help'],
    ['sync', 'adopt', '--help']
  ]) {
    const result = await hactl(args, { home });
    const command = args.join(' ');
    assert.equal(result.exitCode, 0, command);
    assert.match(result.stdout, /hactl\/sync\)/, command);
    assert.match(result.stdout, /without baselines/, command);
    assert.match(result.stdout, /converged/, command);
    assert.match(result.stdout, /--overwrite/, command);
  }
  /* eslint-enable no-await-in-loop */
  const plan = await hactl(['sync', 'plan', '--help'], { home });
  assert.equal(plan.exitCode, 0);
  assert.match(plan.stdout, /inserted/);
  assert.match(plan.stdout, /"moved"/);
  assert.match(plan.stdout, /never\s+change a shape/);
  assert.match(plan.stdout, /10,000\s+element pairs/);
  assert.match(plan.stdout, /--summary/);
  const adopt = await hactl(['sync', 'adopt', '--help'], { home });
  assert.equal(adopt.exitCode, 0);
  assert.match(adopt.stdout, /--path/);
  assert.match(adopt.stdout, /\{id\}/);
  assert.match(adopt.stdout, /layout/);
  assert.match(adopt.stdout, /manifest edit/);
  const overview = await hactl(['sync', '--help'], { home });
  assert.equal(overview.exitCode, 0);
  assert.match(overview.stdout, /layout/);
  assert.match(overview.stdout, /\{id\}/);
  assert.match(plan.stdout, /pruned/);
  assert.match(plan.stdout, /sync release/);
  assert.match(plan.stdout, /integration delete/);
  assert.match(plan.stdout, /YAML\s+configuration is not detected/);
  assert.match(overview.stdout, /owned set/);
  assert.match(overview.stdout, /purges a pruned component/);
  const pull = await hactl(['sync', 'pull', '--help'], { home });
  assert.equal(pull.exitCode, 0);
  assert.match(pull.stdout, /accept-deletion/);
  const release = await hactl(['sync', 'release', '--help'], { home });
  assert.equal(release.exitCode, 0);
  assert.match(release.stdout, /not contacted/);
  assert.match(release.stdout, /baseline/);
});

test('registry entity delete help explains the orphan rule and its limits', async () => {
  const home = await tempDir();
  const result = await hactl(['registry', 'entity', 'delete', '--help'], { home });
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /orphaned/);
  assert.match(result.stdout, /restored/);
  assert.match(result.stdout, /could register it again/);
  assert.match(result.stdout, /affected/);
  assert.match(result.stdout, /dashboards are not checked/);
  assert.match(result.stdout, /cannot be recreated/);
});
