import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import pkg from '../package.json' with { type: 'json' };
import { hactl, setup, tempDir } from './helpers.ts';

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
    ['context', 'set', 'secret-lab', '--url', 'invalid', '--install', 'haos'],
    {
      home: await tempDir()
    }
  );
  assert.equal(result.exitCode, 252);
  assert.match(result.stderr, /^usage_error: invalid context "secret-lab": url must be /);
});

test('command failures preserve exit codes, diagnostics and applicable hints', async () => {
  const home = await tempDir();
  const cases = [
    [['get', 'entities'], 251, /^usage_error: /],
    [['nope'], 251, /^usage_error: /],
    [['ctx', 'list'], 251, /^usage_error: unknown command 'ctx'/],
    [['context', 'describe', 'a'], 251, /^usage_error: /],
    [['context', 'list', '--nope'], 252, /^usage_error: /, /hint: /],
    [['traces', '--context', 'event'], 252, /^usage_error/],
    [['logbook', '--context', 'event'], 252, /^usage_error/],
    [['context', 'list', '--context', 'home-b'], 252, /^usage_error: /],
    [['context', 'set', 'a', '--install', 'nope'], 252, /^usage_error: /],
    [['context', 'set', 'a'], 252, /^usage_error: /],
    [['context', 'delete', 'Home_B'], 252, /^usage_error: invalid context name "Home_B"/],
    [['context', 'delete', 'nope'], 1, /^context_not_found: /, /hint: /]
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

test('bad switches and repeated single-value inputs fail before connecting', async () => {
  const { run, ha } = await setup();
  const hash = '1'.repeat(64);
  const cases = [
    ['apply', 'integration', 'entry'],
    ['apply', 'integration', '--help'],
    ['apply', 'helper', 'input_boolean.test', '--delete'],
    ['apply', '--delete', 'automation', 'a', '--file', '-'],
    ['delete'],
    ['delete', 'device', 'd'],
    ['delete', 'energy'],
    ['delete', 'entity'],
    ['delete', 'service', '--help'],
    ['delete', 'automation', 'a', 'b'],
    ['delete', 'helper', 'input_boolean.test', '--file', '-'],
    ['delete', 'component', 'test', '--dir', '.'],
    ['delete', 'label', 'a', '--allow-unknown-refs'],
    ['delete', 'integration', 'a', '--if-hash', 'bad'],
    ['apply', 'energy', '--file', '--dry-run'],
    ['apply', 'energy', '--file', '--help'],
    ['apply', '--file', '-', 'energy', '--file', '-'],
    ['apply', 'energy', '--file', '-', '--if-hash', hash, '--if-hash', hash],
    ['apply', 'energy', '--file', '-', '--dry-run=false'],
    ['get', 'entity', '--no-count'],
    ['sync', 'push', '--force', '--force'],
    ['sync', 'pull', 'all']
  ];
  await Promise.all(
    cases.map(async (args) => {
      const result = await run(args, '{}');
      assert.equal(result.exitCode, 252, args.join(' '));
      assert.match(result.stderr, /^usage_error:/);
      assert.equal(result.stdout, '');
    })
  );
  assert.deepEqual(ha.urls, []);
});

test('related selects exactly one source before connecting or opening local files', async () => {
  const { run, ha } = await setup();
  await Promise.all(
    [['--workspace', '--references'], ['--references', '--workspace'], ['--workspace']].map(
      async (flags) => {
        const result = await run(['related', 'integration', 'missing', ...flags]);
        assert.equal(result.exitCode, 252);
        assert.equal(result.stdout, '');
        assert.match(
          result.stderr,
          flags.length === 2 ? /--workspace alone/ : /Reference lookup requires/
        );
      }
    )
  );
  assert.deepEqual(ha.urls, []);
});

test('unsupported reference overrides fail on either side of the kind before reading input', async () => {
  const { run, ha, ssh } = await setup();
  const flag = '--allow-unknown-refs';
  await Promise.all(
    ['floor', 'label', 'helper', 'component', 'package'].flatMap((kind) => {
      const item = [kind, 'missing', kind === 'component' ? '--dir' : '--file', 'not-present'];
      return [
        [flag, ...item],
        [...item, flag, '--dry-run']
      ].map(async (args) => {
        const result = await run(['apply', ...args]);
        assert.equal(result.exitCode, 252);
        assert.equal(result.stdout, '');
        assert.match(result.stderr, new RegExp(`Remove ${flag}: apply ${kind}`));
      });
    })
  );
  assert.deepEqual(ha.urls, []);
  assert.deepEqual(ssh.calls, []);
});

test('apply help states the special write rules', async () => {
  const home = await tempDir();
  const result = await hactl(['apply', '--help'], { home });
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /orphaned/);
  assert.match(result.stdout, /restartRequired/);
  const entry = await hactl(['delete', 'integration', '--help'], { home });
  assert.match(entry.stdout, /restartRequired/);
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
