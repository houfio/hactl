import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { type } from 'arktype';
import { app } from '../src/app.ts';
import { errorMeanings } from '../src/errors.ts';
import { settingsSchema } from '../src/settings.ts';
import { hactl, tempDir } from './helpers.ts';

interface Target {
  readonly fullDescription?: string | undefined;
  readonly getAllEntries?: () => readonly {
    readonly name: { readonly original: string };
    readonly target: unknown;
  }[];
}

function commandPaths(target: Target, path: readonly string[] = []): [string[], Target][] {
  return [
    [[...path], target],
    ...(target.getAllEntries?.() ?? []).flatMap((entry) =>
      commandPaths(entry.target as Target, [...path, entry.name.original])
    )
  ];
}

const help = async (...path: string[]) =>
  (await hactl([...path, '--help'], { home: await tempDir() })).stdout;

test('every command and group explains itself beyond its one-line summary', () => {
  for (const [path, target] of commandPaths(app.root as unknown as Target)) {
    assert.ok(target.fullDescription?.includes('\n'), `hactl ${path.join(' ')}`);
  }
});

test('the root help lists every error code', async () => {
  const text = await help();
  for (const code of Object.keys(errorMeanings)) {
    assert.ok(text.includes(`  ${code} `), `missing ${code}`);
  }
});

test("the ctx help's example .hactl.json passes the settings schema", async () => {
  const example = /^ *(\{"context".*\})$/m.exec(await help('ctx'))?.[1];
  assert.ok(example !== undefined, 'no .hactl.json example');
  assert.equal(settingsSchema(JSON.parse(example)) instanceof type.errors, false);
});

test('the ctx help explains the environment variables and the env entry states', async () => {
  const text = (await help('ctx')).replaceAll('\n', ' ');
  for (const part of [
    'HACTL_CONTEXT',
    'HACTL_TOKEN',
    'the nearest .hactl.json',
    'the global config.json',
    '"env"',
    'keychain',
    'secret store',
    'usage_error',
    '"source" is env, project or global'
  ]) {
    assert.ok(text.includes(part), `missing ${part}`);
  }
});

test('the root help and ctx use help name the environment variables', async () => {
  const [root, use] = await Promise.all([help(), help('ctx', 'use')]);
  for (const part of ['HACTL_CONTEXT', 'HACTL_TOKEN']) {
    assert.ok(root.includes(part), `root missing ${part}`);
  }
  assert.ok(use.includes('HACTL_CONTEXT'), 'ctx use missing HACTL_CONTEXT');
});

test('the README shows headless use through the environment', async () => {
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  assert.match(readme, /export HACTL_CONTEXT=/);
  assert.match(readme, /export HACTL_TOKEN=/);
  assert.match(readme, /only to the context/);
});

test('help says what is redacted and where redaction stops', async () => {
  await Promise.all(
    [
      ['call'],
      ['query'],
      ['get', 'entities'],
      ['get', 'devices'],
      ['get', 'areas'],
      ['get', 'floors'],
      ['get', 'labels'],
      ['get', 'services'],
      ['get', 'integrations'],
      ['get', 'repairs'],
      ['check'],
      ['diagnose']
    ].map(async (path) => {
      assert.match(
        (await help(...path)).replaceAll('\n', ' '),
        /REDACTED.*cannot be\s+caught/,
        path.join(' ')
      );
    })
  );
});

test('the logs help names its sources, flags and limits', async () => {
  const text = (await help('logs')).replaceAll('\n', ' ');
  for (const part of [
    'supervisor',
    'app slug',
    '--follow',
    '--lines',
    '--integration',
    'last start',
    'admin',
    'Supervisor',
    'never ends by itself',
    'logger',
    'Redaction cannot catch every secret'
  ]) {
    assert.ok(text.includes(part), `missing ${part}`);
  }
});

test('the check help names its behavior and the apply commands it precedes', async () => {
  const text = (await help('check')).replaceAll('\n', ' ');
  for (const part of [
    'YAML configuration',
    'admin',
    '60 seconds',
    '"warnings"',
    'config_invalid',
    'hactl check && hactl call homeassistant.reload_all --wait 0',
    'homeassistant.restart',
    'REDACTED'
  ]) {
    assert.ok(text.includes(part), `missing ${part}`);
  }
});

test('the diagnose help names its targets, output and neighbors', async () => {
  const text = (await help('diagnose')).replaceAll('\n', ' ');
  for (const part of [
    '--device',
    '--integration',
    '"unavailable"',
    'mutually exclusive',
    'Only reads',
    'hactl check',
    'hactl traces',
    'admin',
    'REDACTED'
  ]) {
    assert.ok(text.includes(part), `missing ${part}`);
  }
});

test('the help says which commands only read and what query accepts', async () => {
  const root = (await help()).replaceAll('\n', ' ');
  assert.match(
    root,
    /`get`, `logs`, `template`, `check` and `diagnose` only read\. Use `call` for actions that change/
  );
  assert.match(root, /`query` only calls services Home Assistant marks as requiring a response/);
  const text = (await help('query')).replaceAll('\n', ' ');
  for (const part of ['hactl get services', '"required"', "integration's own claim", 'private']) {
    assert.ok(text.includes(part), part);
  }
});

test('the template help names its input, output, limits and testing aids', async () => {
  const text = (await help('template')).replaceAll('\n', ' ');
  for (const part of [
    'With - the template is read',
    'JSON',
    'warning:',
    '5 seconds',
    'REDACTED',
    'cannot be caught',
    'trigger',
    '{% set %}',
    'hactl template - < sensor.jinja',
    '| list }}'
  ]) {
    assert.ok(text.includes(part), part);
  }
});
