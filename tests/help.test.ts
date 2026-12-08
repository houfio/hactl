import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { type } from 'arktype';
import { app } from '../src/app.ts';
import { errorMeanings } from '../src/errors.ts';
import { settingsSchema } from '../src/settings.ts';
import { hactl, tempDir } from './helpers.ts';

interface Target {
  readonly brief: string;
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

test('every command and group starts its description with its exact brief', () => {
  for (const [path, target] of commandPaths(app.root as unknown as Target)) {
    const name = ['hactl', ...path].join(' ');
    assert.match(target.brief, /^[A-Z][^\n]*[^.\n]$/, name);
    assert.ok(target.fullDescription?.startsWith(`${target.brief}\n\n`), name);
  }
});

test('the root help lists every error code', async () => {
  const text = await help();
  assert.match(text, /\binternal_error\b/);
  for (const code of Object.keys(errorMeanings)) {
    assert.ok(text.includes(`  ${code} `), `missing ${code}`);
  }
  assert.match(text, /bypass it for authentication only, not for storing or deleting tokens/);
});

test("the ctx help's example .hactl.json passes the settings schema", async () => {
  const example = /^ *(\{"context".*\})$/m.exec(await help('ctx'))?.[1];
  assert.ok(example !== undefined, 'no .hactl.json example');
  assert.equal(settingsSchema(JSON.parse(example)) instanceof type.errors, false);
});

test('ctx set help explains when a container name is required', async () => {
  assert.match(await help('ctx', 'set'), /Container name for Docker; required if none is saved/);
});

test('help explains selection fallback, optional SSH checks and registry-only entity lookup', async () => {
  const [ctx, verify, entities] = await Promise.all([
    help('ctx'),
    help('ctx', 'verify'),
    help('get', 'entities')
  ]);
  assert.match(ctx.replaceAll('\n', ' '), /falls back to the global selection/);
  assert.match(verify, /If no SSH target is set, those checks are skipped/);
  assert.match(entities, /An exact entity ID can find a registry-only entity without --all/);
});

test('call help describes the observation window and its limits', async () => {
  const text = (await help('call')).replaceAll('\n', ' ');
  assert.match(
    text,
    /from the time the call is sent until --wait seconds after Home Assistant replies/
  );
  assert.match(text, /capped at about 24\.9 days/);
  assert.match(text, /Unrelated changes on targeted entities can appear/);
  assert.match(text, /An empty "entities" array means hactl resolved no entity/);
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

test('the README documents headless use and recorded and live event commands', async () => {
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  assert.match(readme, /export HACTL_CONTEXT=/);
  assert.match(readme, /export HACTL_TOKEN=/);
  assert.match(readme, /only to the context/);
  for (const part of ['hactl logbook', 'hactl history', 'hactl traces', '--since']) {
    assert.ok(readme.includes(part), `missing ${part}`);
  }
  assert.match(readme, /hactl watch --entity light\.kitchen --count 3/);
  assert.match(readme, /hactl watch --help/);
  assert.match(readme, /one JSON object per line \(NDJSON\)/);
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
      ['get', 'dashboards'],
      ['check'],
      ['diagnose'],
      ['overview'],
      ['search'],
      ['related'],
      ['traces'],
      ['logbook'],
      ['history'],
      ['watch'],
      ['snapshot'],
      ['components', 'pull'],
      ['components', 'push'],
      ['integration', 'delete'],
      ['registry', 'area', 'create'],
      ['registry', 'area', 'update'],
      ['registry', 'area', 'delete'],
      ['registry', 'floor', 'create'],
      ['registry', 'floor', 'update'],
      ['registry', 'floor', 'delete'],
      ['registry', 'label', 'create'],
      ['registry', 'label', 'update'],
      ['registry', 'label', 'delete'],
      ['registry', 'entity', 'update'],
      ['registry', 'device', 'update']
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
    'required',
    'hactl overview',
    'Only reads',
    'hactl check',
    'hactl related',
    'hactl traces',
    '--limit caps only "logs"',
    'positive whole number',
    'admin',
    'REDACTED'
  ]) {
    assert.ok(text.includes(part), `missing ${part}`);
  }
  assert.match(text, /hactl diagnose --device [a-f0-9]{32}/);
});

test('the overview, search and related help name their behavior and output', async () => {
  const overview = (await help('overview')).replaceAll('\n', ' ');
  for (const part of [
    'read-only summary',
    'counts',
    '"unhealthyIntegrations"',
    '"unavailableEntities"',
    '"recentErrors"',
    '--limit',
    '"unavailable"',
    'missing or unsupported',
    'Any other read error stops the command.',
    'admin token',
    'no SSH',
    'Only reads',
    'REDACTED'
  ]) {
    assert.ok(overview.includes(part), `missing ${part}`);
  }
  const search = (await help('search')).replaceAll('\n', ' ');
  for (const part of [
    '<query>',
    '--type',
    '--limit',
    '--all',
    'aliases are searched for area and floor results',
    'positive whole number',
    'default 20',
    '"score"',
    'Only reads'
  ]) {
    assert.ok(search.includes(part), `missing ${part}`);
  }
  const related = (await help('related')).replaceAll('\n', ' ');
  for (const part of [
    '<kind>',
    '<id>',
    'automation.evening_lights',
    'usage_error',
    'not_found',
    'Only reads'
  ]) {
    assert.ok(related.includes(part), `missing ${part}`);
  }
});

test('integration help explains the entry lifecycle and approval flow', async () => {
  const group = (await help('integration')).replaceAll('\n', ' ');
  for (const part of ['hactl get integrations', 'reload', 'delete', 'admin token', '--dry-run']) {
    assert.ok(group.includes(part), `missing ${part}`);
  }
  const reload = (await help('integration', 'reload')).replaceAll('\n', ' ');
  for (const part of [
    '<entry-id>',
    'hactl get integrations',
    'not_found',
    'cannot unload',
    'disabled',
    'conflict',
    'requireRestart',
    'admin token',
    'unknown'
  ]) {
    assert.ok(reload.includes(part), `missing ${part}`);
  }
  const del = (await help('integration', 'delete')).replaceAll('\n', ' ');
  for (const part of [
    '<entry-id>',
    '--dry-run',
    '--if-hash',
    'hactl get integrations',
    'not_found',
    'unlinked',
    'unavailable',
    'hash',
    'conflict',
    'requireRestart',
    'verified',
    'rollback',
    'automations, scripts and dashboards',
    'admin token'
  ]) {
    assert.ok(del.includes(part), `missing ${part}`);
  }
});

test('registry help explains the fields, approval flow and delete impact', async () => {
  const group = (await help('registry')).replaceAll('\n', ' ');
  for (const part of [
    'areas',
    'floors',
    'labels',
    'entities',
    'devices',
    '--dry-run',
    '--if-hash',
    'hash',
    'admin token'
  ]) {
    assert.ok(group.includes(part), `group missing ${part}`);
  }
  const entity = (await help('registry', 'entity', 'update')).replaceAll('\n', ' ');
  for (const part of [
    '--name',
    '--clear-name',
    '--icon',
    '--area',
    '--alias',
    '--label',
    '--hide',
    '--unhide',
    '--disable',
    '--enable',
    '--new-id',
    '--automatic-id',
    'collision',
    'domain',
    'not updated',
    'requireRestart',
    'reloadDelay',
    'only record of the previous state'
  ]) {
    assert.ok(entity.includes(part), `entity missing ${part}`);
  }
  const del = (await help('registry', 'area', 'delete')).replaceAll('\n', ' ');
  for (const part of ['entities and devices', 'cleared', '--if-hash', 'hash']) {
    assert.ok(del.includes(part), `delete missing ${part}`);
  }
  const [areaCreate, floorCreate] = await Promise.all([
    help('registry', 'area', 'create'),
    help('registry', 'floor', 'create')
  ]);
  assert.doesNotMatch(areaCreate, /--clear-icon/);
  assert.doesNotMatch(floorCreate, /--clear-icon/);
});

test('get help describes the limit and redacted state filter', async () => {
  const entities = (await help('get', 'entities')).replaceAll('\n', ' ');
  assert.match(entities, /printed \(redacted\) state exactly matches/);
  assert.match(entities, /positive whole number/);
  assert.match(entities, /keeps entities whose ID, name, area ID or integration contains/);
  assert.match(entities, /Only entities whose ID, name, area ID or integration contains this/);
});

test('integration and repair help explains when to use counts, limits and ids', async () => {
  const outputs = await Promise.all([help('get', 'integrations'), help('get', 'repairs')]);
  for (const output of outputs) {
    const text = output.replaceAll('\n', ' ');
    assert.match(text, /--count prints \{"count": n\} for all matches/);
    assert.match(text, /Neither can be used with an ID, and they cannot be combined/);
  }
});

test('the help says which commands only read and what query accepts', async () => {
  const root = (await help()).replaceAll('\n', ' ');
  assert.match(
    root,
    /`get`, `overview`, `search`, `related`, `logs`, `history`, `logbook`, `traces`, `watch`, `template`, `check`, `diagnose`, `snapshot` and `diff` only read/
  );
  assert.match(root, /`snapshot --out` and `components pull --out` write only local files/);
  assert.match(
    root,
    /Use `call`, `apply`, `rollback`, `integration`, `registry` and `components push` for actions that change/
  );
  assert.match(
    root,
    /`integration delete --dry-run` and `registry <kind> <op> --dry-run` only read/
  );
  assert.match(root, /`query` only calls services Home Assistant marks as requiring a response/);
  assert.match(root, /`hactl related` shows resources related to one/);
  const text = (await help('query')).replaceAll('\n', ' ');
  for (const part of ['hactl get services', '"required"', "integration's own claim", 'private']) {
    assert.ok(text.includes(part), part);
  }
});

test('the traces, logbook and history help name their behavior and output', async () => {
  const traces = (await help('traces')).replaceAll('\n', ' ');
  for (const part of [
    'last',
    'if none are stored',
    'a token rejected at sign-in fails with unauthorized',
    'within 10 seconds fails with timeout',
    '--summary',
    '--context',
    'child',
    'hactl logbook --context',
    'admin',
    'without an `id`',
    'not_found',
    'REDACTED'
  ]) {
    assert.ok(traces.includes(part), `traces missing ${part}`);
  }
  const logbook = (await help('logbook')).replaceAll('\n', ' ');
  for (const part of [
    '--since',
    '--until',
    '--entity',
    '--device',
    '--context',
    '--limit',
    'last hour',
    'one hour before the end',
    'when Home Assistant returns no entries',
    'hactl traces',
    'hactl history',
    'recorder',
    'unit of measurement',
    'not a hactl connection profile',
    'REDACTED'
  ]) {
    assert.ok(logbook.includes(part), `logbook missing ${part}`);
  }
  assert.match(logbook, /--device only against entries it records with that device/);
  const history = (await help('history')).replaceAll('\n', ' ');
  for (const part of [
    '<entity-id>',
    '--since',
    '--until',
    '--all-changes',
    '--attributes',
    '--limit',
    'last hour',
    'one hour before the end',
    'An entity can be absent even if its ID exists',
    'positive whole number',
    'hactl logbook',
    'unit of measurement',
    'Only reads',
    'REDACTED'
  ]) {
    assert.ok(history.includes(part), `history missing ${part}`);
  }
});

test('the apply, rollback and config get help name their guards and outputs', async () => {
  const apply = (await help('apply')).replaceAll('\n', ' ');
  for (const part of [
    '--file',
    '--delete',
    '--dry-run',
    '--if-hash',
    '--allow-unknown-refs',
    'conflict',
    'backup',
    'read back',
    'not_found',
    'YAML',
    'changes the instance'
  ]) {
    assert.ok(apply.includes(part), `apply missing ${part}`);
  }
  assert.match(apply, /renamed to triggers, conditions and actions/);
  assert.match(apply, /still checks --if-hash/);
  assert.match(apply, /"backupId" appears only for update or delete/);
  assert.match(apply, /the first unknown reference fails with not_found unless/);
  const rollback = (await help('rollback')).replaceAll('\n', ' ');
  for (const part of [
    '--dry-run',
    '--if-hash',
    '--if-absent',
    'currentHash',
    'currentAbsent',
    'conflict',
    'backup',
    'not_found',
    'usage_error',
    'read back',
    'changes the instance'
  ]) {
    assert.ok(rollback.includes(part), `rollback missing ${part}`);
  }
  assert.match(rollback, /Rollback does not block on unknown references/);
  const get = (await help('get')).replaceAll('\n', ' ');
  for (const part of ['automations', 'scripts', 'scenes']) {
    assert.ok(get.includes(part), `get missing ${part}`);
  }
  assert.match(get, /scenes sort by "entity"/);
  const automations = (await help('get', 'automations')).replaceAll('\n', ' ');
  for (const part of ['hactl related', 'hactl traces', 'config "id"', 'entity']) {
    assert.ok(automations.includes(part), `get automations missing ${part}`);
  }
  assert.match(automations, /"entity" is omitted if no live entity matches/);
  assert.match(automations, /--count does not call that API/);
  const root = (await help()).replaceAll('\n', ' ');
  assert.match(root, /`hactl apply` and `hactl rollback` manage editor-managed/);
  assert.match(root, /\bconflict\b +.*stale --if-hash/);
  assert.match(root, /status 2 reports drift rather than a failure/);
});

test('the snapshot and diff help name their schema, scope and outputs', async () => {
  const snapshot = (await help('snapshot')).replaceAll('\n', ' ');
  for (const part of [
    '--domain',
    '--area',
    '--floor',
    '--label',
    '--all',
    '--attributes',
    '--out',
    'schemaVersion',
    'targetFingerprint',
    'scope',
    'hactl diff',
    'hactl overview',
    'atomically',
    'REDACTED',
    'only reads'
  ]) {
    assert.ok(snapshot.includes(part), `snapshot missing ${part}`);
  }
  assert.match(snapshot, /writes or replaces the file atomically/);
  assert.match(snapshot, /the reads are not atomic/);
  const diff = (await help('diff')).replaceAll('\n', ' ');
  for (const part of [
    '--exit-code',
    'standard input',
    'changed',
    'before',
    'after',
    'attributes.',
    'scope',
    'usage_error',
    'not_found',
    'exit status is 2',
    'REDACTED',
    'only reads'
  ]) {
    assert.ok(diff.includes(part), `diff missing ${part}`);
  }
  assert.match(diff, /different context name or URL fails conflict/);
  assert.match(diff, /--cross-instance/);
  assert.match(diff, /version-1 snapshot/);
  assert.match(diff, /Empty lists and absent sides are omitted/);
});

test('the watch help names its output, bounds and redacted-state matching', async () => {
  const text = (await help('watch')).replaceAll('\n', ' ');
  for (const part of [
    'NDJSON',
    '--event',
    '--entity',
    '--device',
    '--domain',
    '--area',
    '--floor',
    '--label',
    '--count',
    '--timeout',
    '--until',
    'state (not a time)',
    'admin',
    'REDACTED',
    'usage_error',
    'hactl logbook --context',
    'hactl traces --context',
    'Only reads'
  ]) {
    assert.ok(text.includes(part), `missing ${part}`);
  }
  assert.match(text, /first bound ends the stream/);
  assert.match(text, /entities created later are not matched/);
  assert.match(text, /--timeout starts after subscribing/);
  assert.match(text, /Without --until, expiry exits successfully/);
  assert.match(text, /If a current state already matches, watch prints one line/);
  const root = (await help()).replaceAll('\n', ' ');
  assert.match(root, /`hactl watch` streams live events/);
  assert.match(root, /`hactl watch` streams one JSON object per line \(NDJSON\)/);
  assert.match(root, /`hactl watch` stream fails after the lines it already printed/);
  assert.match(root, /timeout while waiting for a state also leaves earlier lines/);
  assert.match(root, /\btimeout\b +.*`hactl watch` timed out waiting for a state/);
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

test('dashboard help explains routes, modes, inputs, guards, backups, recovery mode and rendering limits', async () => {
  const getDash = (await help('get', 'dashboards')).replaceAll('\n', ' ');
  for (const part of [
    'dashboard list',
    'storage',
    'yaml',
    'default dashboard',
    'bodyAbsent',
    'recovery mode',
    'Only reads',
    'REDACTED'
  ]) {
    assert.ok(getDash.includes(part), `get dashboards missing ${part}`);
  }
  const apply = (await help('apply')).replaceAll('\n', ' ');
  for (const part of [
    'dashboard',
    '--patch',
    '--if-absent',
    'YAML 1.2',
    'RFC 6902',
    'default dashboard',
    'YAML-mode',
    'recovery mode',
    'private recovery data',
    'persistence, not that the Home Assistant frontend renders'
  ]) {
    assert.ok(apply.includes(part), `apply missing ${part}`);
  }
  const rollback = (await help('rollback')).replaceAll('\n', ' ');
  for (const part of [
    'dashboard',
    'private recovery data',
    'recovery mode',
    'YAML-mode',
    'persistence, not that the frontend renders'
  ]) {
    assert.ok(rollback.includes(part), `rollback missing ${part}`);
  }
});
