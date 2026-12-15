import assert from 'node:assert/strict';
import { test } from 'node:test';
import { errorMeanings } from '../src/cli/diagnostics.ts';
import { writableKinds } from '../src/kinds/index.ts';
import { hactl, tempDir } from './helpers.ts';

test('root setup precedes reference material and describes every error', async () => {
  const home = await tempDir();
  const { stdout } = await hactl(['--help'], { home });
  assert.match(stdout.split('\n').slice(0, 24).join('\n'), /hactl ctx verify/);
  for (const key of [
    ...Object.keys(errorMeanings),
    'HACTL_CONTEXT',
    'HACTL_TOKEN',
    'NDJSON',
    '251',
    '252',
    'redacted',
    'sync pull',
    'sync push'
  ])
    assert.ok(stdout.includes(key), key);
  assert.ok(stdout.indexOf('Change Home Assistant') < stdout.indexOf('Error codes'));
  assert.match((await hactl(['-H'], { home })).stdout, /--help-all/);
  assert.match((await hactl(['ctx', 'set', '--help'], { home })).stdout, /--no-ssh/);
});

test('help respects escaped arguments and does not mistake a flag value for a kind', async () => {
  const home = await tempDir();
  const arg = await hactl(['search', '--', '--help'], { home });
  assert.match(arg.stderr, /^no_context/);
  const file = await hactl(['apply', '--file', 'entity', '--help'], { home });
  assert.match(file.stdout, /Usage: hactl apply <kind>/);
  for (const result of await Promise.all(
    ['service', 'imaginary'].map((kind) => hactl(['apply', kind, '--help'], { home }))
  )) {
    assert.equal(result.exitCode, -4);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^usage_error: .*\nhint: See hactl apply --help/);
  }
});

for (const { name, plural, write } of Object.values(writableKinds)) {
  test(`contextual help for ${name}`, async () => {
    const home = await tempDir();
    const { stdout, exitCode } = await hactl(['apply', name, '--help'], { home });
    assert.equal(exitCode, 0);
    assert.equal((await hactl(['apply', name, '-h'], { home })).stdout, stdout);
    assert.ok(stdout.includes(`hactl get ${plural}`));
    assert.ok(stdout.includes(`${write.exampleId} `));
    assert.equal(stdout.includes('--file'), write.input.type === 'file');
    assert.equal(stdout.includes('--dir'), write.input.type === 'dir');
    assert.equal(stdout.includes('--delete'), write.canDelete);
    assert.match(stdout, /Examples\n  hactl apply .*--dry-run/);
    if (write.usesSsh) assert.match(stdout, /SSH/);
  });
}
