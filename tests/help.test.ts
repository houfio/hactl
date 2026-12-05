import assert from 'node:assert/strict';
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
  assert.match(text, /\binternal_error\b/);
  for (const code of Object.keys(errorMeanings)) {
    assert.ok(text.includes(`  ${code} `), `missing ${code}`);
  }
});

test("the ctx help's example .hactl.json passes the settings schema", async () => {
  const example = /^ *(\{"context".*\})$/m.exec(await help('ctx'))?.[1];
  assert.ok(example !== undefined, 'no .hactl.json example');
  assert.equal(settingsSchema(JSON.parse(example)) instanceof type.errors, false);
});

test('help explains selection fallback, optional SSH checks and registry-only entity lookup', async () => {
  const [ctx, verify, entities] = await Promise.all([
    help('ctx'),
    help('ctx', 'verify'),
    help('get', 'entities')
  ]);
  assert.match(ctx, /falls back to the global selection/);
  assert.match(verify, /If no SSH target is set, those checks are skipped/);
  assert.match(entities, /An exact entity id can find a registry-only entity without --all/);
});

test('call help describes the observation window and its limits', async () => {
  const text = (await help('call')).replaceAll('\n', ' ');
  assert.match(
    text,
    /from the time the call is sent until --wait seconds after Home Assistant replies/
  );
  assert.match(text, /capped at about 24\.9 days/);
  assert.match(text, /Unrelated changes on targeted entities can appear/);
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
      ['get', 'services']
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

test('the help says which commands only read and what query accepts', async () => {
  const root = (await help()).replaceAll('\n', ' ');
  assert.match(root, /`get`, `logs` and `template` only read\. Use `call` for actions that change/);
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
