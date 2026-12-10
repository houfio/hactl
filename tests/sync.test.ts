import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { configHash } from '../src/config-store.ts';
import {
  FakeFetch,
  FakeHa,
  FakeKeychain,
  haFixtures,
  hactl,
  jsonResponse,
  tempDir
} from './helpers.ts';

const fixtures = await haFixtures();
const url = 'https://ha.example';
const script = (id: string, alias = id) => ({ alias, sequence: [] });
const entry = (id: string) => ({ kind: 'script', id, file: `${id}.json` });

const absent = () => jsonResponse({ message: 'Resource not found' }, 404);

async function setup() {
  const home = await tempDir();
  const cwd = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  const contexts = (target = url) =>
    writeFile(
      join(folder, 'contexts.json'),
      JSON.stringify({
        contexts: [
          { name: 'home', url: target, install: { type: 'haos' } },
          { name: 'other', url: 'https://other.example', install: { type: 'haos' } }
        ]
      })
    );
  await contexts();
  await writeFile(join(folder, 'config.json'), '{"context":"home"}');
  const state = await tempDir();
  const privateRoot = join(state, 'hactl', 'sync');
  const keychain = new FakeKeychain();
  const ha = new FakeHa();
  ha.results = { ...fixtures };
  keychain.tokens.set('home', ha.token);
  keychain.tokens.set('other', ha.token);
  const fetch = new FakeFetch();
  const configs = new Map<string, unknown>();
  fetch.respond = ({ url: location, init }) => {
    if (location.endsWith('/api/config'))
      return jsonResponse({ version: '2026.12.0', state: 'RUNNING', components: [] });
    const [, kind, id] = /\/api\/config\/(\w+)\/config\/(.+)$/.exec(location)!;
    const key = `${kind}:${id}`;
    if (init?.method === 'POST') {
      const data = JSON.parse(String(init.body));
      configs.set(key, kind === 'automation' ? { ...data, id } : data);
      return jsonResponse({ result: 'ok' });
    }
    if (init?.method === 'DELETE') {
      configs.delete(key);
      return jsonResponse({ result: 'ok' });
    }
    return configs.has(key) ? jsonResponse(configs.get(key)) : absent();
  };
  const run = (args: readonly string[], from = cwd) =>
    hactl(['sync', ...args], {
      home,
      cwd: from,
      keychain,
      ha,
      fetch,
      env: { XDG_STATE_HOME: state }
    });
  const manifest = (...resources: unknown[]) =>
    writeFile(join(cwd, 'hactl-sync.json'), JSON.stringify({ version: 2, resources }));
  const body = (file: string, value: unknown) => writeFile(join(cwd, file), JSON.stringify(value));
  await manifest();
  const enroll = () => run(['enroll', 'home', url + '/']);
  const plan = async () => {
    const result = await run(['plan']);
    assert.equal(result.exitCode, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const apply = (id: string, approved = id) => run(['apply', id, '--approve', approved]);
  const inspect = async (id: string) => JSON.parse((await run(['journal', id])).stdout);
  const writes = () => fetch.requests.filter(({ init }) => init?.method !== 'GET');
  return {
    cwd,
    home,
    privateRoot,
    fetch,
    configs,
    ha,
    contexts,
    run,
    manifest,
    body,
    enroll,
    plan,
    apply,
    inspect,
    writes
  };
}

function journalId(stderr: string) {
  const match = /hactl sync journal ([\da-f-]+)/.exec(stderr);
  assert.ok(match, stderr);
  return match[1]!;
}

test('strict workspace rejects invalid ownership and unsafe paths', async () => {
  const f = await setup();
  await f.body('same.json', {});
  await f.body('array.json', []);
  await symlink(join(f.home, '.config', 'hactl', 'contexts.json'), join(f.cwd, 'escape.json'));
  /* eslint-disable no-await-in-loop -- Each case replaces the same manifest. */
  for (const resources of [
    [{ ...entry('a'), endpoint: url }],
    [
      { ...entry('a'), file: 'same.json' },
      { ...entry('a'), file: 'same.json' }
    ],
    [
      { ...entry('a'), file: 'same.json' },
      { ...entry('b'), file: 'same.json' }
    ],
    [{ ...entry('a'), file: '../escape.json' }],
    [{ ...entry('a'), file: 'escape.json' }],
    [{ ...entry('a'), file: 'array.json' }],
    [entry('missing')],
    [{ ...entry('a'), kind: 'dashboard' }]
  ]) {
    await f.manifest(...resources);
    assert.match((await f.enroll()).stderr, /^config_error:/);
  }
  /* eslint-enable no-await-in-loop */
  await f.body('hactl-sync.json', { version: 1, resources: [] });
  assert.match((await f.enroll()).stderr, /^config_error:/);
  assert.equal(f.fetch.requests.length, 0);
});

test('enrollment is independent per checkout and rejects selector and URL changes without HA', async () => {
  const f = await setup();
  const first = JSON.parse((await f.enroll()).stdout);
  const reviewed = await f.plan();
  const other = await tempDir();
  await writeFile(join(other, 'hactl-sync.json'), '{"version":2,"resources":[]}');
  assert.match((await f.run(['plan'], other)).stderr, /^conflict:/);
  assert.notEqual(
    JSON.parse((await f.run(['enroll', 'home', url], other)).stdout).enrollmentId,
    first.enrollmentId
  );
  await f.body('.hactl.json', { context: 'other' });
  assert.match((await f.apply(reviewed.planId)).stderr, /^conflict:/);
  assert.match((await f.run(['enroll', 'other', 'https://other.example'])).stderr, /--replace/);
  await f.body('.hactl.json', { context: 'home' });
  await f.contexts('https://replacement.example');
  assert.match((await f.apply(reviewed.planId)).stderr, /^conflict:/);
  await f.contexts();
  const replaced = JSON.parse((await f.run(['enroll', 'home', url, '--replace'])).stdout);
  assert.notEqual(replaced.enrollmentId, first.enrollmentId);
  assert.match((await f.apply(reviewed.planId)).stderr, /not bound/);
  assert.equal(f.fetch.requests.length, 0);
});

test('adopt, three-way plan, approved apply, converged acceptance and pull of deletion', async () => {
  const f = await setup();
  assert.equal((await f.enroll()).stderr, '');
  f.configs.set('script:item', script('item'));
  const adopted = await f.run(['adopt', 'script', 'item']);
  assert.equal(adopted.exitCode, 0, adopted.stderr);
  assert.match((await f.run(['adopt', 'script', 'item'])).stderr, /will not overwrite/);
  assert.equal((await f.plan()).outcomes[0].outcome, 'unchanged');
  await f.body('script-item.json', script('item', 'local'));
  f.configs.set('script:item', script('item', 'remote'));
  assert.equal((await f.plan()).outcomes[0].outcome, 'divergent');
  assert.match((await f.run(['pull', 'script', 'item'])).stderr, /local edits/);
  f.configs.set('script:item', script('item', 'local'));
  const converged = await f.plan();
  assert.equal(converged.outcomes[0].outcome, 'converged');
  assert.equal((await f.apply(converged.planId)).stderr, '');
  assert.equal(f.writes().length, 0);
  await f.body('script-item.json', script('item', 'local update'));
  const update = await f.plan();
  assert.equal(update.outcomes[0].operation, 'update');
  const rejected = await f.apply(update.planId, 'wrong');
  assert.match(rejected.stderr, /^conflict:/);
  assert.equal(rejected.stdout, '');
  const applied = await f.apply(update.planId);
  assert.equal(applied.exitCode, 0, applied.stderr);
  const { journalId: journal } = JSON.parse(applied.stdout);
  const requestCount = f.fetch.requests.length;
  assert.equal((await f.inspect(journal)).operations[0].outcome, 'verified');
  assert.equal(f.fetch.requests.length, requestCount);
  const preimage = join(f.privateRoot, 'preimages', journal, '0.json');
  assert.equal(JSON.parse(await readFile(preimage, 'utf8')).config.alias, 'local');
  if (process.platform !== 'win32') assert.equal((await stat(preimage)).mode & 0o777, 0o600);
  f.configs.set('script:item', script('item', 'HA edit'));
  assert.equal((await f.plan()).outcomes[0].outcome, 'HA-only');
  assert.equal((await f.run(['pull', 'script', 'item'])).stderr, '');
  assert.equal(
    JSON.parse(await readFile(join(f.cwd, 'script-item.json'), 'utf8')).alias,
    'HA edit'
  );
  f.configs.delete('script:item');
  assert.match((await f.run(['pull', 'script', 'item'])).stderr, /accept-deletion/);
  assert.equal((await f.run(['pull', 'script', 'item', '--accept-deletion'])).stderr, '');
  assert.equal((await f.plan()).outcomes.length, 0);
  assert.equal(f.writes().length, 1);
});

test('absence, storage normalization, YAML collisions, and explicit ownership', async () => {
  const f = await setup();
  await f.enroll();
  f.configs.set('automation:a', { id: 'a', alias: 'rule', triggers: [], actions: [] });
  await f.run(['adopt', 'automation', 'a']);
  await f.body('automation-a.json', { alias: 'rule', trigger: [], action: [] });
  assert.equal((await f.plan()).outcomes[0].outcome, 'unchanged');
  await f.body('automation-a.json', { alias: 'rule', trigger: [], triggers: [] });
  assert.match((await f.run(['plan'])).stderr, /cannot contain both/);
  await f.body('new.json', script('new'));
  await f.manifest(entry('new'));
  const candidate = await f.plan();
  assert.equal(candidate.outcomes[0].operation, 'create');
  f.configs.set('script:new', script('new', 'different'));
  assert.match((await f.apply(candidate.planId)).stderr, /^conflict:/);
  assert.match(
    (await f.plan()).outcomes[0].blocked,
    /differs from the local body.*sync adopt script new --overwrite/
  );
  f.configs.delete('script:new');
  f.ha.results['get_states'] = [
    {
      entity_id: 'script.new',
      state: 'off',
      attributes: {},
      last_changed: '2026-01-01',
      last_updated: '2026-01-01'
    }
  ];
  assert.match((await f.plan()).outcomes[0].blocked, /defined in YAML as script.new/);
  const normal = f.fetch.respond;
  /* eslint-disable no-await-in-loop -- Each case replaces the same response handler. */
  for (const response of [
    () => new Response('404: Not Found', { status: 404 }),
    () => jsonResponse({ message: 'Not Found' }, 404),
    () => jsonResponse([], 200),
    () => jsonResponse({ message: 'Forbidden' }, 403)
  ]) {
    f.fetch.respond = (request) => (request.url.endsWith('/new') ? response() : normal(request));
    assert.equal((await f.plan()).outcomes[0].outcome, 'unavailable');
  }
  /* eslint-enable no-await-in-loop */
  assert.equal(f.writes().length, 0);
});

test('plans store no raw bodies; redacted exports, placeholders and token-bearing preimages are refused', async () => {
  const f = await setup();
  await f.enroll();
  f.configs.set('script:secret', { ...script('secret'), password: 'recognized-secret' });
  const refused = await f.run(['adopt', 'script', 'secret']);
  // A credential-looking key name prints redacted, like every path segment does.
  assert.match(
    refused.stderr,
    /deployable export of script "secret": REDACTED \(credential field\)/
  );
  assert.doesNotMatch(refused.stderr + refused.stdout, /recognized-secret/);
  await assert.rejects(readFile(join(f.cwd, 'script-secret.json')), /ENOENT/);
  f.configs.set('script:item', script('item', f.ha.token));
  {
    const path = join(f.privateRoot, 'workspaces');
    const [record] = await readdir(path);
    const file = join(path, record!);
    const enrollment = JSON.parse(await readFile(file, 'utf8'));
    enrollment.baseline['script:item'] = configHash(script('item', f.ha.token));
    await writeFile(file, JSON.stringify(enrollment));
  }
  await f.manifest(entry('item'));
  await f.body('item.json', { ...script('item'), password: 'new-credential' });
  const review = await f.plan();
  assert.match(JSON.stringify(review), /REDACTED/);
  assert.doesNotMatch(JSON.stringify(review), /new-credential|abc\.def\.ghi/);
  assert.doesNotMatch(
    await readFile(join(f.privateRoot, 'plans', review.planId + '.json'), 'utf8'),
    /new-credential|abc\.def\.ghi|password/
  );
  const apply = await f.apply(review.planId);
  assert.match(apply.stderr, /ha_error.*active token/);
  assert.doesNotMatch(apply.stderr, /abc\.def\.ghi/);
  assert.equal((await f.inspect(journalId(apply.stderr))).operations[0].outcome, 'failed');
  await assert.rejects(readdir(join(f.privateRoot, 'preimages')), /ENOENT/);
  await f.body('item.json', { ...script('item'), password: 'REDACTED' });
  assert.match((await f.plan()).outcomes[0].blocked, /redaction placeholder/);
  assert.equal(f.writes().length, 0);
});

test('sync refuses to export alarm and lock codes and redacts them in plan changes', async () => {
  const f = await setup();
  await f.enroll();
  const unconfigured = { sequence: [{ action: 'lock.unlock', data: {} }] };
  const lock = (code: string) => ({ sequence: [{ action: 'lock.unlock', data: { code } }] });
  const alarm = {
    sequence: [{ service: 'alarm_control_panel.alarm_disarm', data_template: { code: 7312 } }]
  };
  f.configs.set('script:alarm', alarm);
  assert.match(
    (await f.run(['adopt', 'script', 'alarm'])).stderr,
    /deployable export of script "alarm": sequence\[0\]\.data_template\.code \(redaction placeholder\)/
  );
  await assert.rejects(readFile(join(f.cwd, 'script-alarm.json')), /ENOENT/);
  f.configs.set('script:lock', unconfigured);
  assert.equal((await f.run(['adopt', 'script', 'lock'])).stderr, '');
  f.configs.set('script:lock', lock('7392'));
  const refused = await f.run(['pull', 'script', 'lock']);
  assert.match(
    refused.stderr,
    /deployable export of script "lock": sequence\[0\]\.data\.code \(redaction placeholder\)/
  );
  assert.doesNotMatch(refused.stderr, /7392/);
  assert.deepEqual(
    JSON.parse(await readFile(join(f.cwd, 'script-lock.json'), 'utf8')),
    unconfigured
  );
  await f.body('script-lock.json', lock('8536'));
  const review = await f.plan();
  assert.deepEqual(review.outcomes[0].changes, [
    { path: 'sequence[0].data.code', live: 'REDACTED', local: 'REDACTED' }
  ]);
  assert.doesNotMatch(JSON.stringify(review.outcomes), /7392|8536|7312/);
});

test('stale input and create collision refuse before writes; late conflict preserves verified results', async () => {
  const f = await setup();
  await f.enroll();
  await f.manifest(entry('a'), entry('b'), entry('c'));
  await Promise.all(['a', 'b', 'c'].map((id) => f.body(`${id}.json`, script(id))));
  const old = await f.plan();
  await f.body('a.json', script('a', 'local edit'));
  const stale = await f.apply(old.planId);
  assert.equal(stale.stdout, '');
  assert.match(stale.stderr, /^conflict:/);
  assert.equal((await f.inspect(journalId(stale.stderr))).phase, 'refused');
  const race = await f.plan();
  f.configs.set('script:b', script('b', 'HA race'));
  assert.match((await f.apply(race.planId)).stderr, /^conflict:/);
  assert.equal(f.writes().length, 0);
  f.configs.delete('script:b');
  const approved = await f.plan();
  const normal = f.fetch.respond;
  f.fetch.respond = async (request) => {
    if (request.init?.method === 'POST') {
      const dir = join(f.privateRoot, 'journals');
      const histories = await Promise.all(
        (await readdir(dir)).map(async (file) =>
          JSON.parse(await readFile(join(dir, file), 'utf8'))
        )
      );
      const active = histories.find((journal) => journal.planId === approved.planId);
      assert.equal(active.operations[0].outcome, 'in-flight');
      f.configs.set('script:b', script('b', 'HA race'));
    }
    return normal(request);
  };
  const partial = await f.apply(approved.planId);
  assert.equal(partial.stdout, '');
  assert.match(partial.stderr, /^conflict:/);
  const journal = await f.inspect(journalId(partial.stderr));
  assert.equal(journal.phase, 'halted');
  assert.deepEqual(
    journal.operations.map((op: { outcome: string }) => op.outcome),
    ['verified', 'failed', 'unattempted']
  );
  assert.equal(f.writes().length, 1);
});

test('a new approved apply reconciles interrupted dispatch without replay', async () => {
  const f = await setup();
  const enrollment = JSON.parse((await f.enroll()).stdout);
  await f.manifest(entry('a'), entry('b'));
  await f.body('a.json', script('a'));
  await f.body('b.json', script('b'));
  const review = await f.plan();
  const id = '00000000-0000-0000-0000-000000000001';
  const dir = join(f.privateRoot, 'journals');
  await mkdir(dir);
  await writeFile(
    join(dir, id + '.json'),
    JSON.stringify({
      version: 1,
      id,
      planId: review.planId,
      enrollment: enrollment.enrollmentId,
      phase: 'applying',
      context: 'home',
      url,
      operations: ['a', 'b'].map((resourceId) => ({
        kind: 'script',
        id: resourceId,
        operation: 'create',
        outcome: 'in-flight',
        desired: configHash(script(resourceId))
      }))
    })
  );
  f.configs.set('script:a', script('a'));
  const result = await f.apply(review.planId);
  assert.match(result.stderr, /interrupted apply/);
  assert.equal(result.stdout, '');
  const reconciled = await f.inspect(id);
  assert.equal(reconciled.phase, 'halted');
  assert.deepEqual(
    reconciled.operations.map((op: { outcome: string }) => op.outcome),
    ['verified', 'unknown']
  );
  assert.match((await f.apply(review.planId)).stderr, /accepted baselines changed/);
  assert.deepEqual(
    (await f.plan()).outcomes.map((item: { outcome: string }) => item.outcome),
    ['unchanged', 'local-only']
  );
  assert.equal(f.writes().length, 0);
});

test('ambiguous dispatch with unavailable read-back halts and leaves later work unattempted', async () => {
  const f = await setup();
  await f.enroll();
  await f.manifest(entry('a'), entry('b'));
  await f.body('a.json', script('a'));
  await f.body('b.json', script('b'));
  const plan = await f.plan();
  const normal = f.fetch.respond;
  let dispatched = false;
  f.fetch.respond = (req) => {
    if (req.init?.method === 'POST') dispatched = true;
    if (dispatched) throw new TypeError('transport lost');
    return normal(req);
  };
  const result = await f.apply(plan.planId);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^unreachable:/);
  const journal = await f.inspect(journalId(result.stderr));
  assert.equal(journal.phase, 'halted');
  assert.deepEqual(
    journal.operations.map((op: { outcome: string }) => op.outcome),
    ['unknown', 'unattempted']
  );
  assert.equal(f.writes().length, 1);
});

test('a halted create with unavailable read-back recovers ownership without replay', async () => {
  const f = await setup();
  await f.enroll();
  await f.manifest(entry('a'));
  await f.body('a.json', script('a'));
  const reviewed = await f.plan();
  const normal = f.fetch.respond;
  f.fetch.respond = (request) =>
    request.init?.method === 'GET' && f.configs.has('script:a')
      ? new Response('Unavailable', { status: 503 })
      : normal(request);
  const unavailable = await f.apply(reviewed.planId);
  assert.match(unavailable.stderr, /persistence could not be verified/);
  const id = journalId(unavailable.stderr);
  assert.equal((await f.inspect(id)).operations[0].outcome, 'unknown');
  f.fetch.respond = normal;
  assert.match((await f.apply(reviewed.planId)).stderr, /reconciled/);
  assert.equal((await f.inspect(id)).operations[0].outcome, 'verified');
  assert.equal((await f.plan()).outcomes[0].outcome, 'unchanged');
  assert.equal(f.writes().length, 1);
});

test('preflight refuses when unchanged or HA-only items are no longer readable', async () => {
  const f = await setup();
  await f.enroll();
  f.configs.set('script:unchanged', script('unchanged'));
  f.configs.set('script:remote', script('remote'));
  assert.equal((await f.run(['adopt', 'script', 'unchanged'])).stderr, '');
  assert.equal((await f.run(['adopt', 'script', 'remote'])).stderr, '');
  f.configs.set('script:remote', script('remote', 'HA edit'));
  await f.body('new.json', script('new'));
  await f.manifest(
    entry('new'),
    { ...entry('unchanged'), file: 'script-unchanged.json' },
    { ...entry('remote'), file: 'script-remote.json' }
  );
  const plan = await f.plan();
  assert.equal(plan.outcomes[1].outcome, 'unchanged');
  assert.equal(plan.outcomes[2].outcome, 'HA-only');
  const normal = f.fetch.respond;
  const unavailable = (id: string) => {
    f.fetch.respond = (request) =>
      request.url.endsWith('/' + id)
        ? new Response('Unavailable', { status: 503 })
        : normal(request);
  };
  unavailable('unchanged');
  assert.match((await f.apply(plan.planId)).stderr, /conflict: script "unchanged"/);
  unavailable('remote');
  assert.match((await f.apply(plan.planId)).stderr, /conflict: script "remote"/);
  assert.equal(f.writes().length, 0);
});

test('preflight rechecks literal references and records a rejected dispatch as failed', async () => {
  const f = await setup();
  await f.enroll();
  await f.manifest(entry('a'));
  await f.body('a.json', { sequence: [{ action: 'light.turn_on' }] });
  const plan = await f.plan();
  assert.equal(plan.outcomes[0].operation, 'create');
  const services = f.ha.results['get_services'];
  f.ha.results['get_services'] = {};
  const stale = await f.apply(plan.planId);
  assert.match(stale.stderr, /unknown references/);
  assert.equal((await f.inspect(journalId(stale.stderr))).phase, 'refused');
  assert.equal(f.writes().length, 0);
  f.ha.results['get_services'] = services;
  const normal = f.fetch.respond;
  f.fetch.respond = (request) =>
    request.init?.method === 'POST'
      ? jsonResponse({ message: 'Message malformed' }, 400)
      : normal(request);
  const refused = await f.apply(plan.planId);
  assert.match(refused.stderr, /returned HTTP 400/);
  const journal = await f.inspect(journalId(refused.stderr));
  assert.equal(journal.phase, 'halted');
  assert.equal(journal.operations[0].outcome, 'failed');
});

test('interrupted export verifies the intended local body before advancing its baseline', async () => {
  const f = await setup();
  const { enrollmentId } = JSON.parse((await f.enroll()).stdout);
  f.configs.set('script:a', script('a'));
  await f.run(['adopt', 'script', 'a']);
  const { readWorkspace } = await import('../src/sync-workspace.ts');
  const path = join(f.privateRoot, 'intents', enrollmentId + '.json');
  const intended = script('a', 'new remote');
  await f.body('script-a.json', intended);
  await writeFile(
    path,
    JSON.stringify({
      version: 1,
      resource: { kind: 'script', id: 'a' },
      result: (await readWorkspace(f.cwd)).digest,
      value: configHash(intended)
    })
  );
  const unrelated = script('a', 'different local edit');
  await f.body('script-a.json', unrelated);
  assert.match((await f.run(['plan'])).stderr, /needs local repair/);
  assert.deepEqual(JSON.parse(await readFile(join(f.cwd, 'script-a.json'), 'utf8')), unrelated);
  await f.body('script-a.json', intended);
  f.configs.set('script:a', intended);
  assert.equal((await f.plan()).outcomes[0].outcome, 'unchanged');
  await assert.rejects(readFile(path), /ENOENT/);
});

test('a fresh enrollment converges matching entries and apply records baselines without writes', async () => {
  const f = await setup();
  f.configs.set('script:a', script('a'));
  f.configs.set('script:b', script('b', 'Bee'));
  await f.manifest(entry('a'), entry('b'));
  await f.body('a.json', script('a'));
  await f.body('b.json', script('b', 'Bee'));
  await f.enroll();
  const plan = await f.plan();
  assert.deepEqual(
    plan.outcomes.map((o: { outcome: string }) => o.outcome),
    ['converged', 'converged']
  );
  assert.equal(plan.outcomes[0].operation, undefined);
  const applied = await f.apply(plan.planId);
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.equal(f.writes().length, 0);
  const next = await f.plan();
  assert.deepEqual(
    next.outcomes.map((o: { outcome: string }) => o.outcome),
    ['unchanged', 'unchanged']
  );
});

test('an unbaselined entry that differs plans divergent naming adopt --overwrite', async () => {
  const f = await setup();
  f.configs.set('script:a', script('a', 'live'));
  await f.manifest(entry('a'));
  await f.body('a.json', script('a', 'stale'));
  await f.enroll();
  const plan = await f.plan();
  assert.equal(plan.outcomes[0].outcome, 'divergent');
  assert.match(plan.outcomes[0].blocked, /sync adopt script a --overwrite/);
  const applied = await f.apply(plan.planId);
  assert.notEqual(applied.exitCode, 0);
  assert.equal(f.writes().length, 0);
});

test('a delete:true manifest entry fails validation before contacting HA', async () => {
  const f = await setup();
  await f.manifest({ kind: 'script', id: 'a', delete: true });
  assert.match((await f.enroll()).stderr, /^config_error:/);
  await f.manifest();
  await f.enroll();
  await f.manifest({ kind: 'script', id: 'a', delete: true });
  const requests = f.fetch.requests.length;
  /* eslint-disable no-await-in-loop -- Each case is a separate command run. */
  for (const args of [['plan'], ['adopt', 'script', 'a']]) {
    const result = await f.run(args);
    assert.match(result.stderr, /^config_error:/, args.join(' '));
  }
  /* eslint-enable no-await-in-loop */
  assert.equal(f.fetch.requests.length, requests);
});

test('a live change between plan and apply fails the converged re-baseline', async () => {
  const f = await setup();
  f.configs.set('script:a', script('a'));
  await f.manifest(entry('a'));
  await f.body('a.json', script('a'));
  await f.enroll();
  const plan = await f.plan();
  f.configs.set('script:a', script('a', 'raced'));
  assert.match((await f.apply(plan.planId)).stderr, /conflict:.*no longer matches/s);
  assert.equal(f.writes().length, 0);
});

test('adopt --overwrite replaces the local body of an unbaselined entry', async () => {
  const f = await setup();
  f.configs.set('script:a', script('a', 'live'));
  await f.manifest(entry('a'));
  await f.body('a.json', script('a', 'stale'));
  await f.enroll();
  const adopt = await f.run(['adopt', 'script', 'a', '--overwrite']);
  assert.equal(adopt.exitCode, 0, adopt.stderr);
  const out = JSON.parse(adopt.stdout);
  assert.equal(out.operation, 'adopt');
  assert.equal(out.overwritten, true);
  assert.equal(out.file, 'a.json');
  assert.deepEqual(JSON.parse(await readFile(join(f.cwd, 'a.json'), 'utf8')), script('a', 'live'));
  assert.equal((await f.plan()).outcomes[0].outcome, 'unchanged');
  assert.equal(f.writes().length, 0);
});

test('adopt --overwrite refuses baselined and missing entries', async () => {
  const f = await setup();
  f.configs.set('script:a', script('a'));
  await f.manifest();
  await f.enroll();
  assert.equal((await f.run(['adopt', 'script', 'a'])).exitCode, 0);
  let refused = await f.run(['adopt', 'script', 'a', '--overwrite']);
  assert.match(refused.stderr, /conflict.*baseline/);
  assert.match(refused.stderr, /sync pull script a/);
  refused = await f.run(['adopt', 'script', 'none', '--overwrite']);
  assert.match(refused.stderr, /conflict.*existing manifest entry/);
  assert.match(refused.stderr, /without --overwrite/);
});

test('adopt of an unbaselined entry without --overwrite points to --overwrite', async () => {
  const f = await setup();
  f.configs.set('script:a', script('a'));
  await f.manifest(entry('a'));
  await f.body('a.json', script('a'));
  await f.enroll();
  const adopt = await f.run(['adopt', 'script', 'a']);
  assert.match(adopt.stderr, /adopt will not overwrite/);
  assert.match(adopt.stderr, /sync adopt script a --overwrite/);
});

test('an interrupted overwrite is recovered like an interrupted pull', async () => {
  const f = await setup();
  const { enrollmentId } = JSON.parse((await f.enroll()).stdout);
  f.configs.set('script:a', script('a', 'live'));
  await f.manifest(entry('a'));
  await f.body('a.json', script('a', 'stale'));
  const { readWorkspace } = await import('../src/sync-workspace.ts');
  const path = join(f.privateRoot, 'intents', enrollmentId + '.json');
  const intended = script('a', 'live');
  await f.body('a.json', intended);
  await mkdir(join(f.privateRoot, 'intents'), { recursive: true });
  await writeFile(
    path,
    JSON.stringify({
      version: 1,
      resource: { kind: 'script', id: 'a' },
      result: (await readWorkspace(f.cwd)).digest,
      value: configHash(intended)
    })
  );
  await f.body('a.json', script('a', 'stale'));
  assert.match((await f.run(['plan'])).stderr, /needs local repair/);
  assert.deepEqual(JSON.parse(await readFile(join(f.cwd, 'a.json'), 'utf8')), script('a', 'stale'));
  await f.body('a.json', intended);
  assert.equal((await f.plan()).outcomes[0].outcome, 'unchanged');
  await assert.rejects(readFile(path), /ENOENT/);
});

test('plan review reports list edits by element and --summary counts them', async () => {
  const f = await setup();
  assert.equal((await f.enroll()).stderr, '');
  f.configs.set('script:item', {
    alias: 'item',
    sequence: [
      { alias: 'start', action: 'light.turn_on', target: { entity_id: 'light.kitchen' } },
      { alias: 'vars', variables: { a: 1, b: 2 } },
      { alias: 'mid', action: 'light.turn_off', target: { entity_id: 'light.kitchen' } }
    ]
  });
  assert.equal((await f.run(['adopt', 'script', 'item'])).stderr, '');
  await f.body('script-item.json', {
    alias: 'item',
    sequence: [
      { alias: 'start', action: 'light.turn_on', target: { entity_id: 'light.kitchen' } },
      { alias: 'vars', variables: { a: 1 } },
      { alias: 'vars-2', variables: { b: 2, password: 'sup3r-s3cret' } },
      { alias: 'middle', action: 'light.turn_off', target: { entity_id: 'light.kitchen' } }
    ]
  });
  const review = await f.plan();
  assert.equal(review.outcomes[0].outcome, 'local-only');
  assert.equal(review.outcomes[0].operation, 'update');
  assert.deepEqual(review.outcomes[0].changes, [
    { path: 'sequence[1].variables.b', live: 2 },
    {
      path: 'sequence[2]',
      change: 'inserted',
      local: { alias: 'vars-2', variables: { b: 2, password: 'REDACTED' } }
    },
    {
      path: 'sequence[3].alias',
      livePath: 'sequence[2].alias',
      live: 'mid',
      local: 'middle'
    }
  ]);
  assert.doesNotMatch(JSON.stringify(review), /sup3r-s3cret/);

  const summaryResult = await f.run(['plan', '--summary']);
  assert.equal(summaryResult.exitCode, 0, summaryResult.stderr);
  const summary = JSON.parse(summaryResult.stdout);
  assert.deepEqual(summary.counts, {
    outcomes: { 'local-only': 1 },
    operations: { update: 1 }
  });
  assert.deepEqual(summary.outcomes, [
    {
      kind: 'script',
      id: 'item',
      outcome: 'local-only',
      operation: 'update',
      changes: 3
    }
  ]);
  assert.doesNotMatch(JSON.stringify(summary), /sup3r-s3cret/);
  const readPlan = (id: string) =>
    readFile(join(f.privateRoot, 'plans', id + '.json'), 'utf8').then(JSON.parse);
  const saved = await readPlan(summary.planId);
  const full = await f.plan();
  assert.deepEqual(
    { ...saved, id: undefined },
    { ...(await readPlan(full.planId)), id: undefined }
  );
  const applied = await f.apply(summary.planId);
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.equal((await f.plan()).outcomes[0].outcome, 'unchanged');
});

test('plan review reports reordered steps as moves', async () => {
  const f = await setup();
  await f.enroll();
  f.configs.set('script:item', {
    alias: 'item',
    sequence: [
      { alias: 'a', action: 'light.turn_on' },
      { alias: 'b', action: 'light.turn_off' }
    ]
  });
  await f.run(['adopt', 'script', 'item']);
  await f.body('script-item.json', {
    alias: 'item',
    sequence: [
      { alias: 'b', action: 'light.turn_off' },
      { alias: 'a', action: 'light.turn_on' }
    ]
  });
  const review = await f.plan();
  const changes = review.outcomes[0].changes;
  assert.ok(changes.length >= 1);
  for (const change of changes) {
    assert.equal(change.change, 'moved', JSON.stringify(changes));
    assert.ok(change.path && change.livePath);
  }
});

test('adopt chooses the export path by --path, layout or default and preserves layout', async () => {
  const f = await setup();
  const layout = { script: 'scripts/{id}.json', automation: 'automations/{id}.json' };
  await writeFile(
    join(f.cwd, 'hactl-sync.json'),
    JSON.stringify({ version: 2, layout, resources: [] })
  );
  assert.equal((await f.enroll()).stderr, '');
  f.configs.set('script:a', script('a'));
  f.configs.set('automation:b', { id: 'b', alias: 'b', triggers: [], actions: [] });
  f.configs.set('scene:c', { id: 'c', name: 'c', entities: {} });

  // --path beats the layout
  let adopt = await f.run(['adopt', 'script', 'a', '--path', 'flat/a.json']);
  assert.equal(adopt.exitCode, 0, adopt.stderr);
  assert.equal(JSON.parse(adopt.stdout).file, 'flat/a.json');
  assert.deepEqual(JSON.parse(await readFile(join(f.cwd, 'flat', 'a.json'), 'utf8')), script('a'));

  // the layout renders the kind's template
  adopt = await f.run(['adopt', 'automation', 'b']);
  assert.equal(adopt.exitCode, 0, adopt.stderr);
  assert.equal(JSON.parse(adopt.stdout).file, 'automations/b.json');
  assert.equal(JSON.parse(await readFile(join(f.cwd, 'automations', 'b.json'), 'utf8')).alias, 'b');

  // no template and no --path keeps the kind default
  adopt = await f.run(['adopt', 'scene', 'c']);
  assert.equal(JSON.parse(adopt.stdout).file, 'scene-c.json');

  // adopt preserves the layout in the rewritten manifest
  let manifest = JSON.parse(await readFile(join(f.cwd, 'hactl-sync.json'), 'utf8'));
  assert.deepEqual(manifest.layout, layout);
  assert.deepEqual(
    manifest.resources.map((resource: { file: string }) => resource.file),
    ['flat/a.json', 'automations/b.json', 'scene-c.json']
  );

  // pull keeps the entry's path and the layout
  f.configs.set('script:a', script('a', 'drifted'));
  assert.equal((await f.run(['pull', 'script', 'a'])).stderr, '');
  manifest = JSON.parse(await readFile(join(f.cwd, 'hactl-sync.json'), 'utf8'));
  assert.deepEqual(manifest.layout, layout);
  assert.equal(manifest.resources[0].file, 'flat/a.json');
  assert.equal(JSON.parse(await readFile(join(f.cwd, 'flat', 'a.json'), 'utf8')).alias, 'drifted');
});

test('adopt --path refusals write nothing', async () => {
  const f = await setup();
  await f.enroll();
  f.configs.set('script:a', script('a'));
  const requests = f.fetch.requests.length;
  /* eslint-disable no-await-in-loop -- Each case is a separate bad flag. */
  for (const args of [
    ['adopt', 'script', 'a', '--path', 'a.yaml'],
    ['adopt', 'script', 'a', '--path', 'a.yml'],
    ['adopt', 'script', 'a', '--path', '../a.json'],
    ['adopt', 'script', 'a', '--path', 'sub/../a.json'],
    ['adopt', 'script', 'a', '--path', '/abs/a.json'],
    ['adopt', 'script', 'a', '--path', 'a.json', '--overwrite'],
    ['adopt', 'script', 'a', '--overwrite', '--path', 'a.json']
  ]) {
    const result = await f.run(args);
    assert.match(result.stderr, /^usage_error:/, args.join(' '));
    assert.equal(result.stdout, '', args.join(' '));
  }
  /* eslint-enable no-await-in-loop */
  assert.equal(f.fetch.requests.length, requests);

  // an existing file refuses
  await f.body('taken.json', {});
  const taken = await f.run(['adopt', 'script', 'a', '--path', 'taken.json']);
  assert.match(taken.stderr, /^conflict:.*already exists/);

  // a path owned by another entry refuses
  f.configs.set('script:b', script('b'));
  assert.equal((await f.run(['adopt', 'script', 'b', '--path', 'owned/b.json'])).exitCode, 0);
  const owned = await f.run(['adopt', 'script', 'a', '--path', 'owned/b.json']);
  assert.match(owned.stderr, /^conflict:.*another entry/);

  // a symlinked parent refuses
  await mkdir(join(f.cwd, 'elsewhere'));
  await symlink('elsewhere', join(f.cwd, 'linked'));
  const linked = await f.run(['adopt', 'script', 'a', '--path', 'linked/a.json']);
  assert.match(linked.stderr, /symlinks are not allowed/);
  await assert.rejects(readFile(join(f.cwd, 'elsewhere', 'a.json')), /ENOENT/);
});

test('layout is validated on workspace read; --overwrite keeps the entry path', async () => {
  const f = await setup();
  /* eslint-disable no-await-in-loop -- Each case is a separate manifest. */
  for (const layout of [
    { bogus: 'x/{id}.json' },
    { script: 'scripts/all.json' },
    { script: 'scripts/{id}-{id}.json' },
    { script: '../x/{id}.json' },
    { dashboard: 'boards/{id}.json' },
    'nope'
  ]) {
    await writeFile(
      join(f.cwd, 'hactl-sync.json'),
      JSON.stringify({ version: 2, layout, resources: [] })
    );
    assert.match((await f.enroll()).stderr, /^config_error:.*layout/, JSON.stringify(layout));
  }
  /* eslint-enable no-await-in-loop */
  assert.equal(f.fetch.requests.length, 0);

  // an unbaselined entry keeps its own path under --overwrite, ignoring layout
  await writeFile(
    join(f.cwd, 'hactl-sync.json'),
    JSON.stringify({
      version: 2,
      layout: { script: 'scripts/{id}.json' },
      resources: [{ kind: 'script', id: 'x', file: 'x.json' }]
    })
  );
  await f.body('x.json', script('x', 'stale'));
  assert.equal((await f.enroll()).stderr, '');
  f.configs.set('script:x', script('x', 'live'));
  const overwritten = await f.run(['adopt', 'script', 'x', '--overwrite']);
  assert.equal(overwritten.exitCode, 0, overwritten.stderr);
  assert.equal(JSON.parse(overwritten.stdout).file, 'x.json');
  assert.deepEqual(JSON.parse(await readFile(join(f.cwd, 'x.json'), 'utf8')), script('x', 'live'));
  const manifest = JSON.parse(await readFile(join(f.cwd, 'hactl-sync.json'), 'utf8'));
  assert.equal(manifest.resources[0].file, 'x.json');
  assert.deepEqual(manifest.layout, { script: 'scripts/{id}.json' });
});

test('a removed entry plans a pruned delete, applies it and forgets the baseline', async () => {
  const f = await setup();
  await f.enroll();
  f.configs.set('script:a', script('a'));
  await f.run(['adopt', 'script', 'a']);
  await f.manifest();
  await rm(join(f.cwd, 'script-a.json'));
  const plan = await f.plan();
  assert.equal(plan.outcomes[0].pruned, true);
  assert.equal(plan.outcomes[0].outcome, 'local-only');
  assert.equal(plan.outcomes[0].operation, 'delete');
  const summary = JSON.parse((await f.run(['plan', '--summary'])).stdout);
  assert.equal(summary.outcomes[0].pruned, true);
  assert.equal(summary.outcomes[0].operation, 'delete');
  const applied = await f.apply(plan.planId);
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.equal(f.configs.has('script:a'), false);
  const [record] = await readdir(join(f.privateRoot, 'workspaces'));
  const enrollment = JSON.parse(await readFile(join(f.privateRoot, 'workspaces', record!), 'utf8'));
  assert.equal('script:a' in enrollment.baseline, false);
  assert.equal((await f.plan()).outcomes.length, 0);
});

test('a plan mixes kept entries and pruned items in order', async () => {
  const f = await setup();
  await f.enroll();
  f.configs.set('script:a', script('a'));
  f.configs.set('script:b', script('b'));
  f.configs.set('automation:c', { id: 'c', alias: 'c', triggers: [], actions: [] });
  await f.run(['adopt', 'script', 'a']);
  await f.run(['adopt', 'script', 'b']);
  await f.run(['adopt', 'automation', 'c']);
  await f.manifest({ kind: 'script', id: 'a', file: 'script-a.json' });
  await rm(join(f.cwd, 'automation-c.json'));
  await rm(join(f.cwd, 'script-b.json'));
  const plan = await f.plan();
  assert.deepEqual(
    plan.outcomes.map((item: { kind: string; id: string }) => `${item.kind}:${item.id}`),
    ['script:a', 'automation:c', 'script:b']
  );
  assert.equal(plan.outcomes[0].outcome, 'unchanged');
  assert.deepEqual(
    plan.outcomes.slice(1).map((item: { pruned?: boolean }) => item.pruned),
    [true, true]
  );
});

test('a pruned ID changed in HA blocks the delete naming pull and release', async () => {
  const f = await setup();
  await f.enroll();
  f.configs.set('script:a', script('a'));
  await f.run(['adopt', 'script', 'a']);
  f.configs.set('script:a', script('a', 'edited'));
  await f.manifest();
  await rm(join(f.cwd, 'script-a.json'));
  const plan = await f.plan();
  assert.equal(plan.outcomes[0].pruned, true);
  assert.equal(plan.outcomes[0].outcome, 'divergent');
  assert.match(
    plan.outcomes[0].blocked,
    /changed in Home Assistant since the last sync.*sync pull script a.*sync release script a/s
  );
  assert.match((await f.apply(plan.planId)).stderr, /blocked by script "a"/);
  assert.equal(f.configs.has('script:a'), true);
});

test('a pruned ID already gone in HA converges and forgets its baseline', async () => {
  const f = await setup();
  await f.enroll();
  f.configs.set('script:a', script('a'));
  await f.run(['adopt', 'script', 'a']);
  f.configs.delete('script:a');
  await f.manifest();
  await rm(join(f.cwd, 'script-a.json'));
  const plan = await f.plan();
  assert.equal(plan.outcomes[0].pruned, true);
  assert.equal(plan.outcomes[0].outcome, 'converged');
  const applied = await f.apply(plan.planId);
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.equal(f.writes().length, 0);
  const [record] = await readdir(join(f.privateRoot, 'workspaces'));
  const enrollment = JSON.parse(await readFile(join(f.privateRoot, 'workspaces', record!), 'utf8'));
  assert.equal('script:a' in enrollment.baseline, false);
});

test('a fresh enrollment plans nothing for live configs without an entry', async () => {
  const f = await setup();
  f.configs.set('script:stray', script('stray'));
  await f.enroll();
  assert.deepEqual((await f.plan()).outcomes, []);
});

test('a baseline change between plan and apply fails the apply', async () => {
  const f = await setup();
  await f.enroll();
  f.configs.set('script:a', script('a'));
  await f.run(['adopt', 'script', 'a']);
  await f.manifest();
  await rm(join(f.cwd, 'script-a.json'));
  const plan = await f.plan();
  const released = await f.run(['release', 'script', 'a']);
  assert.equal(released.exitCode, 0, released.stderr);
  assert.match((await f.apply(plan.planId)).stderr, /accepted baselines changed/);
  assert.equal(f.configs.has('script:a'), true);
});

test('an interrupted prune verifies absence and forgets the baseline', async () => {
  const f = await setup();
  const { enrollmentId } = JSON.parse((await f.enroll()).stdout);
  f.configs.set('script:a', script('a'));
  await f.run(['adopt', 'script', 'a']);
  await f.manifest();
  await rm(join(f.cwd, 'script-a.json'));
  const review = await f.plan();
  const id = '00000000-0000-0000-0000-000000000009';
  await mkdir(join(f.privateRoot, 'journals'));
  await writeFile(
    join(f.privateRoot, 'journals', id + '.json'),
    JSON.stringify({
      version: 1,
      id,
      planId: review.planId,
      enrollment: enrollmentId,
      phase: 'applying',
      context: 'home',
      url,
      operations: [
        { kind: 'script', id: 'a', operation: 'delete', outcome: 'in-flight', desired: null }
      ]
    })
  );
  f.configs.delete('script:a');
  const result = await f.apply(review.planId);
  assert.match(result.stderr, /interrupted apply/);
  assert.equal((await f.inspect(id)).operations[0].outcome, 'verified');
  assert.match((await f.apply(review.planId)).stderr, /accepted baselines changed/);
  assert.equal((await f.plan()).outcomes.length, 0);
});

test('an unverified prune keeps its baseline and stays owned', async () => {
  const f = await setup();
  const { enrollmentId } = JSON.parse((await f.enroll()).stdout);
  f.configs.set('script:a', script('a'));
  await f.run(['adopt', 'script', 'a']);
  await f.manifest();
  await rm(join(f.cwd, 'script-a.json'));
  const review = await f.plan();
  const id = '00000000-0000-0000-0000-000000000010';
  await mkdir(join(f.privateRoot, 'journals'));
  await writeFile(
    join(f.privateRoot, 'journals', id + '.json'),
    JSON.stringify({
      version: 1,
      id,
      planId: review.planId,
      enrollment: enrollmentId,
      phase: 'applying',
      context: 'home',
      url,
      operations: [
        { kind: 'script', id: 'a', operation: 'delete', outcome: 'in-flight', desired: null }
      ]
    })
  );
  const result = await f.apply(review.planId);
  assert.match(result.stderr, /interrupted apply/);
  assert.equal((await f.inspect(id)).operations[0].outcome, 'unknown');
  const next = await f.plan();
  assert.equal(next.outcomes[0].pruned, true);
  assert.equal(next.outcomes[0].operation, 'delete');
});

test('re-adding a pruned ID plans a create', async () => {
  const f = await setup();
  await f.enroll();
  f.configs.set('script:a', script('a'));
  await f.run(['adopt', 'script', 'a']);
  await f.manifest();
  await rm(join(f.cwd, 'script-a.json'));
  f.configs.delete('script:a');
  const prune = await f.plan();
  assert.equal((await f.apply(prune.planId)).exitCode, 0);
  await f.manifest({ kind: 'script', id: 'a', file: 'a.json' });
  await f.body('a.json', script('a'));
  const plan = await f.plan();
  assert.equal(plan.outcomes[0].pruned, undefined);
  assert.equal(plan.outcomes[0].operation, 'create');
});

test('pull --accept-deletion preserves layout and an interrupted removal recovers', async () => {
  const f = await setup();
  const { readWorkspace } = await import('../src/sync-workspace.ts');
  await writeFile(
    join(f.cwd, 'hactl-sync.json'),
    JSON.stringify({ version: 2, layout: { script: 'scripts/{id}.json' }, resources: [] })
  );
  await f.enroll();
  f.configs.set('script:a', script('a'));
  assert.equal((await f.run(['adopt', 'script', 'a'])).exitCode, 0);
  f.configs.delete('script:a');
  const pull = await f.run(['pull', 'script', 'a', '--accept-deletion']);
  assert.equal(pull.exitCode, 0, pull.stderr);
  const manifest = JSON.parse(await readFile(join(f.cwd, 'hactl-sync.json'), 'utf8'));
  assert.deepEqual(manifest.resources, []);
  assert.deepEqual(manifest.layout, { script: 'scripts/{id}.json' });
  await assert.rejects(stat(join(f.cwd, 'scripts', 'a.json')));
  // Re-adopt, then simulate an interruption after entry and file were removed.
  f.configs.set('script:a', script('a'));
  assert.equal((await f.run(['adopt', 'script', 'a'])).exitCode, 0);
  f.configs.delete('script:a');
  await writeFile(
    join(f.cwd, 'hactl-sync.json'),
    JSON.stringify({ version: 2, layout: { script: 'scripts/{id}.json' }, resources: [] })
  );
  await rm(join(f.cwd, 'scripts', 'a.json'));
  const { enrollmentId } = JSON.parse((await f.enroll()).stdout);
  const result = (await readWorkspace(f.cwd)).digest;
  await writeFile(
    join(f.privateRoot, 'intents', enrollmentId + '.json'),
    JSON.stringify({
      version: 1,
      resource: { kind: 'script', id: 'a' },
      result,
      forget: true,
      absentPath: 'scripts/a.json'
    })
  );
  assert.equal((await f.plan()).outcomes.length, 0);
  const [record] = await readdir(join(f.privateRoot, 'workspaces'));
  const enrollment = JSON.parse(await readFile(join(f.privateRoot, 'workspaces', record!), 'utf8'));
  assert.equal('script:a' in enrollment.baseline, false);
});

test('sync release removes entry, file and baseline without any HA request', async () => {
  const f = await setup();
  await f.enroll();
  f.configs.set('script:a', script('a'));
  await f.run(['adopt', 'script', 'a']);
  const requests = f.fetch.requests.length;
  const sent = f.ha.sent.length;
  const released = await f.run(['release', 'script', 'a']);
  assert.equal(released.exitCode, 0, released.stderr);
  assert.deepEqual(JSON.parse(released.stdout), {
    kind: 'script',
    id: 'a',
    operation: 'release',
    file: 'script-a.json'
  });
  assert.equal(f.fetch.requests.length, requests);
  assert.equal(f.ha.sent.length, sent);
  const manifest = JSON.parse(await readFile(join(f.cwd, 'hactl-sync.json'), 'utf8'));
  assert.deepEqual(manifest.resources, []);
  await assert.rejects(stat(join(f.cwd, 'script-a.json')));
  assert.equal(f.configs.has('script:a'), true);
  assert.equal((await f.plan()).outcomes.length, 0);
  assert.equal((await f.run(['adopt', 'script', 'a'])).exitCode, 0);
});

test('sync release refuses to discard unapplied local changes', async () => {
  const f = await setup();
  await f.enroll();
  f.configs.set('script:a', script('a'));
  await f.run(['adopt', 'script', 'a']);
  await f.body('script-a.json', script('a', 'edited'));
  const released = await f.run(['release', 'script', 'a']);
  assert.match(released.stderr, /conflict:.*discard local changes/);
  const manifest = JSON.parse(await readFile(join(f.cwd, 'hactl-sync.json'), 'utf8'));
  assert.equal(manifest.resources.length, 1);
  assert.equal((await stat(join(f.cwd, 'script-a.json'))).isFile(), true);
  const plan = await f.plan();
  assert.equal(plan.outcomes[0].operation, 'update');
});

test('sync release covers unbaselined entries, bare baselines and misses', async () => {
  const f = await setup();
  await f.enroll();
  await f.manifest(entry('a'));
  await f.body('a.json', script('a'));
  const unbaselined = await f.run(['release', 'script', 'a']);
  assert.equal(unbaselined.exitCode, 0, unbaselined.stderr);
  const manifest = JSON.parse(await readFile(join(f.cwd, 'hactl-sync.json'), 'utf8'));
  assert.deepEqual(manifest.resources, []);
  await assert.rejects(stat(join(f.cwd, 'a.json')));
  f.configs.set('script:b', script('b'));
  await f.run(['adopt', 'script', 'b']);
  await f.manifest();
  await rm(join(f.cwd, 'script-b.json'));
  const bare = await f.run(['release', 'script', 'b']);
  assert.equal(bare.exitCode, 0, bare.stderr);
  assert.deepEqual(JSON.parse(bare.stdout), { kind: 'script', id: 'b', operation: 'release' });
  assert.match(
    (await f.run(['release', 'script', 'none'])).stderr,
    /not_found.*nothing to release/
  );
});

test('an interrupted release recovers like an interrupted pull', async () => {
  const f = await setup();
  const { readWorkspace } = await import('../src/sync-workspace.ts');
  const { enrollmentId } = JSON.parse((await f.enroll()).stdout);
  f.configs.set('script:a', script('a'));
  await f.run(['adopt', 'script', 'a']);
  await f.manifest();
  await rm(join(f.cwd, 'script-a.json'));
  const result = (await readWorkspace(f.cwd)).digest;
  await mkdir(join(f.privateRoot, 'intents'), { recursive: true });
  await writeFile(
    join(f.privateRoot, 'intents', enrollmentId + '.json'),
    JSON.stringify({
      version: 1,
      resource: { kind: 'script', id: 'a' },
      result,
      forget: true,
      absentPath: 'script-a.json'
    })
  );
  const released = await f.run(['release', 'script', 'a']);
  assert.match(released.stderr, /not_found.*nothing to release/);
  const [record] = await readdir(join(f.privateRoot, 'workspaces'));
  const enrollment = JSON.parse(await readFile(join(f.privateRoot, 'workspaces', record!), 'utf8'));
  assert.equal('script:a' in enrollment.baseline, false);
});
