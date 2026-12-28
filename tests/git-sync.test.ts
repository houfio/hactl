import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { parse } from 'yaml';
import { configHash } from '../src/apply/store.ts';
import { parseTar } from '../src/ha/tar.ts';
import { candidates } from '../src/sync/candidates.ts';
import { changesOf } from '../src/sync/changes.ts';
import { withWorkspace } from '../src/sync/guard.ts';
import {
  answerManifests,
  jsonResponse,
  remoteComponent,
  saveAsHa,
  setup as baseSetup,
  tempDir
} from './helpers.ts';

const now = Temporal.Instant.from('2026-01-01T09:00:00.000Z');

const automationConfig = {
  alias: 'Evening',
  trigger: [{ platform: 'state', entity_id: 'light.kitchen' }],
  action: [{ action: 'light.turn_on', target: { entity_id: 'light.kitchen' } }]
};

const scriptConfig = {
  alias: 'Wake up',
  sequence: [{ action: 'light.turn_on', target: { entity_id: 'light.kitchen' } }]
};

const sceneConfig = {
  name: 'Party',
  entities: { 'light.kitchen': { state: 'on' } }
};

test('editable JSON round trips without a workspace or writes', async () => {
  const { run, store, cwd } = await setup();
  store.configs.set('automation:evening', saveAsHa('automation', 'evening', automationConfig));
  store.configs.set('script:wake_up', saveAsHa('script', 'wake_up', scriptConfig));
  store.configs.set('scene:party', saveAsHa('scene', 'party', sceneConfig));
  store.helpers.set('input_boolean.guest', {
    domain: 'input_boolean',
    id: 'guest',
    settings: { id: 'guest', name: 'Guest' }
  });
  store.dashboards.set('my-home', {
    itemId: 'd1',
    url_path: 'my-home',
    title: 'Home',
    icon: null,
    mode: 'storage',
    show_in_sidebar: true,
    require_admin: false,
    body: { views: [] }
  });
  const items = [
    ['automation', 'evening'],
    ['script', 'wake_up'],
    ['scene', 'party'],
    ['helper', 'input_boolean.guest'],
    ['dashboard', 'my-home'],
    ['area', 'kitchen'],
    ['floor', 'ground'],
    ['label', 'night'],
    ['entity', 'light.kitchen'],
    ['device', 'dev-kitchen']
  ] as const;
  await Promise.all(
    items.map(async ([kind, id]) => {
      const result = await run(['get', kind, id, '--config']);
      assert.equal(result.exitCode, 0, result.stderr);
      const preview = await run(['apply', kind, id, '--file', '-', '--dry-run'], result.stdout);
      assert.equal(preview.exitCode, 0, preview.stderr);
      assert.equal(JSON.parse(preview.stdout).operation, 'noop', kind);
    })
  );
  assert.deepEqual(await readdir(cwd), []);
  assert.ok(!store.events.some((event) => /\/(create|update|delete|save)$/.test(event)));
});

test('editable export rejects incompatible options before connecting', async () => {
  const { run, store } = await setup();
  await Promise.all(
    [
      ['entity'],
      ['entity', 'light.kitchen', '--domain', 'light'],
      ['device', 'd1', '--diagnostics'],
      ['area', 'kitchen', '--count'],
      ['component', 'demo'],
      ['integration', 'c1']
    ].map(async (args) => {
      const result = await run(['get', ...args, '--config']);
      assert.match(result.stderr, /usage_error/);
      assert.equal(result.stdout, '');
    })
  );
  assert.deepEqual(store.events, []);
});

async function setup(configs?: Map<string, unknown>) {
  const env = await baseSetup({
    ssh: { target: 'lex@host', install: 'docker', container: 'ha' }
  });
  for (const [key, value] of configs ?? []) {
    env.store.configs.set(key, value as Record<string, unknown>);
  }
  const cwd = await tempDir();
  /** Command names (REST `METHOD url` or `ws <command>`) in the order HA saw them. */
  const events: string[] = [];
  const respond = env.fetch.respond;
  env.fetch.respond = (request) => {
    const editor = /\/api\/config\/(automation|script|scene)\/config\/(.+)$/.exec(request.url);
    const item = editor === null ? request.url : `${editor[1]}:${editor[2]}`;
    events.push(`${request.init?.method ?? 'GET'} ${item}`);
    return respond(request);
  };
  env.ha.onCommand = (command) => events.push(`ws ${command}`);
  const store = env.store as typeof env.store & { events: string[] };
  store.events = events;
  const run = (args: readonly string[], stdin?: string) => env.run(args, stdin, { cwd, now });
  return { run, ha: env.ha, fetch: env.fetch, ssh: env.ssh, cwd, home: env.home, store };
}

const lockPath = (cwd: string) => join(cwd, 'hactl-lock.json');
test('exact read selection snapshots only the requested file or deletion', async () => {
  const cwd = await tempDir();
  const select = (kind: 'energy' | 'script', id: string) =>
    withWorkspace(
      cwd,
      { readOnly: true },
      async (workspace) => (await candidates(workspace, { kind, ids: [id] })).ops
    );
  await writeFile(join(cwd, 'energy.yaml'), '{}');
  await symlink(cwd, join(cwd, 'scripts'));
  assert.equal((await select('energy', 'preferences'))[0]?.type, 'file');
  assert.deepEqual((await readdir(cwd)).sort(), ['energy.yaml', 'scripts']);
  await assert.rejects(select('script', 'example'), /not a directory/);
  await rm(join(cwd, 'scripts'));
  await writeLock(cwd, { script: { example: 'a'.repeat(64) } });
  assert.deepEqual(await select('script', 'example'), [
    { kind: 'script', id: 'example', type: 'missing' }
  ]);
  await writeFile(join(cwd, '.hactl-sync.guard'), 'other');
  await assert.rejects(select('script', 'example'), /busy/);
});
type LockItems = Record<string, Record<string, { hash: string; id?: string }>>;
/** The version-checked lock's `items` map. */
const readLock = async (cwd: string): Promise<LockItems> => {
  const data = JSON.parse(await readFile(lockPath(cwd), 'utf8')) as {
    version?: number;
    items?: LockItems;
  };
  assert.equal(data.version, 1);
  return data.items ?? {};
};
/** A bare hash is a shorthand for a `{ hash }` lock entry. */
const writeLock = (
  cwd: string,
  items: Record<string, Record<string, string | { hash: string; id?: string }>>
) =>
  writeFile(
    lockPath(cwd),
    JSON.stringify({
      version: 1,
      items: Object.fromEntries(
        Object.entries(items).map(([kind, ids]) => [
          kind,
          Object.fromEntries(
            Object.entries(ids).map(([id, entry]) => [
              id,
              typeof entry === 'string' ? { hash: entry } : entry
            ])
          )
        ])
      )
    })
  );
/** The lock's managed ids per kind, plus a shape check on the hashes. */
const lockedIds = (lock: LockItems, kind: string): string[] => {
  for (const entry of Object.values(lock[kind] ?? {})) {
    assert.match(entry.hash, /^[0-9a-f]{64}$/);
  }
  return Object.keys(lock[kind] ?? {}).sort();
};
const someHash = '0'.repeat(64);

test('changes describe each side against the last sync, in every combination', () => {
  for (const [base, local, live, expected] of [
    [undefined, 'a', undefined, { local: 'added' }],
    [undefined, undefined, 'a', { remote: 'added' }],
    [undefined, 'a', 'a', { local: 'added', remote: 'added', same: true }],
    [undefined, 'a', 'b', { local: 'added', remote: 'added' }],
    ['a', 'a', 'a', {}],
    ['a', 'b', 'a', { local: 'modified' }],
    ['a', undefined, 'a', { local: 'deleted' }],
    ['a', 'a', 'b', { remote: 'modified' }],
    ['a', 'a', undefined, { remote: 'deleted' }],
    ['a', 'b', 'b', { local: 'modified', remote: 'modified', same: true }],
    ['a', 'b', 'c', { local: 'modified', remote: 'modified' }],
    ['a', 'b', undefined, { local: 'modified', remote: 'deleted' }],
    ['a', undefined, 'b', { local: 'deleted', remote: 'modified' }],
    ['a', undefined, undefined, { local: 'deleted', remote: 'deleted', same: true }]
  ] as const)
    assert.deepEqual(changesOf(base, live, local), expected);
});

test('status scopes HA reads, ignores comments and never establishes ownership', async () => {
  const { run, cwd, ha, store, ssh } = await setup(
    new Map([['script:wake_up', saveAsHa('script', 'wake_up', scriptConfig)]])
  );
  assert.match((await run(['sync', 'status'])).stderr, /^config_error/);
  assert.equal(ha.urls.length, 0);
  await mkdir(join(cwd, 'scripts'));
  const file = join(cwd, 'scripts', 'wake_up.yaml');
  await writeFile(file, JSON.stringify(scriptConfig));
  const args = ['sync', 'status', 'script', 'wake_up'];
  assert.deepEqual((await run(args)).json(), [
    { kind: 'script', id: 'wake_up', local: 'added', remote: 'added', same: true }
  ]);
  assert.deepEqual(await readdir(cwd), ['scripts']);
  await run(['sync', 'pull', 'script', 'wake_up']);
  await mkdir(join(cwd, 'custom_components', 'demo'), { recursive: true });
  const lock = await readFile(lockPath(cwd));
  await writeFile(file, `# comment\n${JSON.stringify(scriptConfig)}`);
  assert.deepEqual((await run(args)).json(), []);
  assert.deepEqual((await run([...args, '--all'])).json(), [{ kind: 'script', id: 'wake_up' }]);
  assert.equal(ssh.calls.length, 0);
  assert.equal(store.events.filter((x) => x.startsWith('POST')).length, 0);
  assert.deepEqual(await readFile(lockPath(cwd)), lock);
  assert.match((await run(['sync', 'status', 'script', 'unknown'])).stderr, /^not_found/);
  assert.deepEqual((await run(['sync', 'status', 'automation'])).json(), []);
});

test('writer guard refuses overlap and external changes, then releases on failure', async () => {
  const { cwd, run } = await setup();
  await writeLock(cwd, {});
  await assert.rejects(
    withWorkspace(cwd, { readOnly: false }, async () => {
      for (const args of [
        ['status'],
        ['forget', 'script', 'one', '--force'],
        ['push', 'script', 'one', '--force'],
        ['push', 'script', 'one', '--dry-run']
      ]) {
        // eslint-disable-next-line no-await-in-loop -- Exercise both paths under one guard.
        assert.match((await run(['sync', ...args])).stderr, /^conflict: workspace busy/);
      }
      await writeFile(lockPath(cwd), '{"version":1,"items":{}}\n');
    }),
    /changed during sync/
  );
  assert.deepEqual(await readdir(cwd), ['hactl-lock.json']);
});

test('independent CLI process cannot write a busy workspace, including with force', async () => {
  const { cwd } = await setup();
  const other = await tempDir();
  const cli = join(import.meta.dirname, '../src/cli.ts');
  await withWorkspace(cwd, { readOnly: false }, async () => {
    await assert.rejects(
      promisify(execFile)(process.execPath, [cli, 'sync', 'push', '--force'], { cwd }),
      /workspace busy/
    );
    await withWorkspace(other, { readOnly: false }, async () => {});
  });
  await writeFile(join(cwd, '.hactl-sync.guard'), 'abandoned');
  await assert.rejects(
    withWorkspace(cwd, { readOnly: false }, async () => {}),
    /workspace busy/
  );
});

test('forget refuses malformed input and symlinks, then cancels a missing-file deletion', async () => {
  const { cwd, run } = await setup();
  const path = join(cwd, 'scripts', 'sample.yaml');
  await mkdir(join(cwd, 'scripts'));
  await writeLock(cwd, { script: { sample: someHash } });
  const args = ['sync', 'forget', 'script', 'sample', '--force'];
  await writeFile(path, '[broken');
  assert.match((await run(args)).stderr, /^config_error/);
  await rm(path);
  await symlink(lockPath(cwd), path);
  assert.match((await run(args)).stderr, /^config_error/);
  await rm(path);
  assert.deepEqual((await run(args)).json(), [
    {
      kind: 'script',
      id: 'sample',
      operation: 'forget',
      local: 'deleted'
    }
  ]);
  assert.deepEqual(await readLock(cwd), {});
});

test('status reports renamed paths, not two unrelated HA items', async () => {
  const { run, cwd } = await renamedLamp();
  await writeFile(join(cwd, 'entities', 'light.reading_lamp.yaml'), 'name: Other\n');
  assert.deepEqual((await run(['sync', 'status', 'entity', 'light.lamp'])).json(), [
    {
      kind: 'entity',
      id: 'light.lamp',
      remote: 'renamed',
      newId: 'light.reading_lamp',
      occupied: true
    }
  ]);
});

test('a failed second read leaves no partial status and checkpoints only completed pulls', async () => {
  const { cwd, run, fetch } = await setup(
    new Map([['script:a', saveAsHa('script', 'a', scriptConfig)]])
  );
  await mkdir(join(cwd, 'scripts'));
  await writeFile(join(cwd, 'scripts/a.yaml'), 'alias: Old\nsequence: []\n');
  await writeFile(join(cwd, 'scripts/b.yaml'), 'alias: Old\nsequence: []\n');
  const old = configHash({ alias: 'Old', sequence: [] });
  await writeLock(cwd, { script: { a: old, b: old } });
  const respond = fetch.respond;
  fetch.respond = (req) =>
    req.url.endsWith('/script/config/b') ? jsonResponse({}, 500) : respond(req);
  const status = await run(['sync', 'status']);
  assert.equal(status.stdout, '');
  assert.match(status.stderr, /^ha_error/);
  const result = await run(['sync', 'pull']);
  assert.match(result.stderr, /^ha_error/);
  const lock = await readLock(cwd);
  assert.notEqual(lock['script']?.['a']?.hash, old);
  assert.equal(lock['script']?.['b']?.hash, old);
  assert.match(await readFile(join(cwd, 'scripts/a.yaml'), 'utf8'), /Wake up/);
  assert.match(await readFile(join(cwd, 'scripts/b.yaml'), 'utf8'), /Old/);
});

test('forget previews offline, protects edits and prevents the next push from deleting HA', async () => {
  const { run, cwd, ha, store } = await setup(
    new Map([['script:wake_up', saveAsHa('script', 'wake_up', scriptConfig)]])
  );
  await run(['sync', 'pull', 'script', 'wake_up']);
  const connections = ha.urls.length;
  const file = join(cwd, 'scripts', 'wake_up.yaml');
  const args = ['sync', 'forget', 'script', 'wake_up'];
  await writeFile(file, 'alias: Changed\nsequence: []\n');
  assert.match((await run(args)).stderr, /^conflict/);
  assert.deepEqual((await run([...args, '--dry-run', '--force'])).json(), [
    {
      kind: 'script',
      id: 'wake_up',
      operation: 'forget',
      local: 'modified'
    }
  ]);
  assert.ok((await readLock(cwd))['script']);
  assert.equal((await run([...args, '--force'])).exitCode, 0);
  assert.deepEqual(await readdir(join(cwd, 'scripts')), []);
  assert.deepEqual(await readLock(cwd), {});
  assert.equal(ha.urls.length, connections);
  assert.match((await run(args)).stderr, /^not_found/);
  assert.equal((await run(['sync', 'push'])).exitCode, 0);
  assert.ok(store.configs.has('script:wake_up'));
});

const scripts = (...ids: string[]) =>
  new Map(ids.map((id) => [`script:${id}`, saveAsHa('script', id, scriptConfig)]));

test('pulling several items uses one connection and each unique ID once', async () => {
  const { run, cwd, ha } = await setup(scripts('a', 'b', 'c'));
  const pull = ['sync', 'pull', 'script', 'b', 'a', 'b'];
  assert.deepEqual((await run([...pull, '--dry-run'])).json(), [
    { kind: 'script', id: 'b', operation: 'create', remote: 'added' },
    { kind: 'script', id: 'a', operation: 'create', remote: 'added' }
  ]);
  assert.deepEqual(await readdir(cwd), []);
  const connections = ha.urls.length;
  assert.deepEqual((await run(pull)).json(), [
    { kind: 'script', id: 'b', operation: 'create', remote: 'added' },
    { kind: 'script', id: 'a', operation: 'create', remote: 'added' }
  ]);
  assert.equal(ha.urls.length, connections + 1);
  assert.deepEqual((await readdir(join(cwd, 'scripts'))).sort(), ['a.yaml', 'b.yaml']);
  assert.deepEqual(lockedIds(await readLock(cwd), 'script'), ['a', 'b']);
});

test('a refused item stops a pull of several before anything is written, naming all', async () => {
  const { run, cwd, store } = await setup(scripts('a', 'b'));
  await run(['sync', 'pull', 'script', 'b']);
  const edited = join(cwd, 'scripts', 'b.yaml');
  await writeFile(edited, 'alias: Mine\nsequence: []\n');
  const lock = await readFile(lockPath(cwd));
  for (const flags of [[], ['--dry-run']]) {
    // eslint-disable-next-line no-await-in-loop -- Execution first, then its preview.
    const result = await run(['sync', 'pull', 'script', 'a', 'b', 'gone', 'lost', ...flags]);
    assert.equal(result.stdout, '');
    assert.match(
      result.stderr,
      /^conflict: 3 of 4 items refused, nothing was changed: .*b\.yaml" has local edits; .*"gone" does not exist; .*"lost" does not exist/
    );
  }
  assert.deepEqual(await readdir(join(cwd, 'scripts')), ['b.yaml']);
  assert.deepEqual(await readFile(lockPath(cwd)), lock);
  store.configs.delete('script:a');
  assert.match(
    (await run(['sync', 'pull', 'script', 'a', 'gone'])).stderr,
    /^not_found: 2 of 2 items refused/
  );
});

test('a pull of several reads each item once and writes nothing if a read fails', async () => {
  const { run, cwd, fetch } = await setup(scripts('a', 'b'));
  const respond = fetch.respond;
  fetch.respond = (request) => {
    if (request.url.endsWith('/script/config/b')) throw new TypeError('down');
    return respond(request);
  };
  const pull = ['sync', 'pull', 'script', 'a', 'b'];
  assert.match((await run(pull)).stderr, /^unreachable:/);
  assert.deepEqual(await readdir(cwd), []);
  fetch.respond = respond;
  const before = fetch.requests.length;
  assert.equal((await run(pull)).exitCode, 0);
  assert.equal(fetch.requests.length, before + 2);
  assert.deepEqual(lockedIds(await readLock(cwd), 'script'), ['a', 'b']);
});

test('status, pull and push preview read entities and registries in one request each', async () => {
  const { run, ha } = await setup();
  const ids = ['light.kitchen', 'sensor.hall_temp', 'switch.hidden_plug'];
  const sent = async (...args: string[]) => {
    const before = ha.sent.length;
    const result = await run(['sync', ...args]);
    assert.equal(result.exitCode, 0, result.stderr);
    return ha.sent
      .slice(before)
      .map((message) => String(message['type']))
      .filter((type) => /_registry\/(get|list)/.test(type) && !/area|label/.test(type));
  };
  const bulk = ['config/entity_registry/get_entries'];
  assert.deepEqual(await sent('pull', 'entity', ...ids), bulk);
  assert.deepEqual(await sent('pull'), bulk);
  assert.deepEqual(await sent('status'), bulk);
  assert.deepEqual(await sent('push', '--dry-run'), bulk);
  assert.deepEqual(await sent('pull', 'device', 'dev-kitchen', 'dev-plug'), [
    'config/device_registry/list'
  ]);
});

test('parallel reads stay bounded and report the first failure in order', async () => {
  const ids = Array.from({ length: 20 }, (_, index) => `s${String(index).padStart(2, '0')}`);
  const { run, cwd, fetch } = await setup(scripts(...ids));
  await writeLock(cwd, { script: Object.fromEntries(ids.map((id) => [id, someHash])) });
  await run(['sync', 'pull', '--force']);
  await writeLock(cwd, { script: Object.fromEntries(ids.map((id) => [id, someHash])) });
  const respond = fetch.respond;
  let active = 0;
  let peak = 0;
  fetch.respond = async (request) => {
    peak = Math.max(peak, ++active);
    // The later failure arrives first.
    await new Promise((resolve) => setTimeout(resolve, request.url.endsWith('/s03') ? 15 : 1));
    active -= 1;
    return /\/s0[35]$/.test(request.url)
      ? jsonResponse({ message: request.url.slice(-3) }, 500)
      : respond(request);
  };
  const { stderr } = await run(['sync', 'pull']);
  assert.match(stderr, /^ha_error:.*s03.*\(pulling scripts\/s03\.yaml\)/);
  assert.equal(peak, 8);
  const lock = await readLock(cwd);
  assert.deepEqual(
    ids.filter((id) => lock['script']?.[id]?.hash !== someHash),
    ['s00', 's01', 's02']
  );
});

test('pulling both IDs of a renamed entity is checked as a whole', async () => {
  const { run, cwd } = await renamedLamp();
  const taken = await run(['sync', 'pull', 'entity', 'light.reading_lamp', 'light.lamp']);
  assert.match(taken.stderr, /^conflict:.*is taken/);
  assert.deepEqual(lockedIds(await readLock(cwd), 'entity'), ['light.lamp']);
  const moved = await run(['sync', 'pull', 'entity', 'light.lamp', 'light.reading_lamp']);
  assert.equal(moved.exitCode, 0, moved.stderr);
  assert.deepEqual(lockedIds(await readLock(cwd), 'entity'), ['light.reading_lamp']);
});

test('forgetting several items checks all of them before removing any', async () => {
  const { run, cwd, ha } = await setup(scripts('a', 'b', 'c'));
  await run(['sync', 'pull', 'script', 'a', 'b', 'c']);
  const connections = ha.urls.length;
  const file = join(cwd, 'scripts', 'b.yaml');
  const original = await readFile(file);
  await writeFile(file, 'alias: Mine\nsequence: []\n');
  const forget = ['sync', 'forget', 'script'];
  assert.match(
    (await run([...forget, 'a', 'b', 'nope'])).stderr,
    /^conflict: 2 of 3 items refused, nothing was changed: .*b\.yaml" has local edits; .*"nope" is not tracked/
  );
  assert.deepEqual(lockedIds(await readLock(cwd), 'script'), ['a', 'b', 'c']);
  await writeFile(file, original);
  assert.deepEqual((await run([...forget, 'a', 'b'])).json(), [
    { kind: 'script', id: 'a', operation: 'forget' },
    { kind: 'script', id: 'b', operation: 'forget' }
  ]);
  assert.deepEqual(await readdir(join(cwd, 'scripts')), ['c.yaml']);
  assert.deepEqual(lockedIds(await readLock(cwd), 'script'), ['c']);
  assert.equal(ha.urls.length, connections);
});

// --- workspace layout ---

test('a wrong file type inside a kind folder fails config_error without contacting HA', async () => {
  const { run, cwd, ha, fetch } = await setup();
  await mkdir(join(cwd, 'automations'), { recursive: true });
  await writeFile(join(cwd, 'automations', 'evening.json'), '{}');
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^config_error: "automations\/evening\.json"/);
  assert.equal(fetch.requests.length, 0);
  assert.equal(ha.urls.length, 0);
});

test('neither pull nor push follows a kind folder outside the workspace', async () => {
  const { run, cwd } = await setup();
  const outside = await tempDir();
  await symlink(outside, join(cwd, 'scripts'), 'dir');
  const push = await run(['sync', 'push']);
  const pull = await run(['sync', 'pull', 'script', 'sample']);
  for (const result of [push, pull]) assert.match(result.stderr, /^config_error: "scripts"/);
  assert.deepEqual(await readdir(outside), []);
});

test('files outside the kind folders are ignored', async () => {
  const { run, cwd } = await setup();
  await writeFile(join(cwd, 'README.md'), '# notes\n');
  await mkdir(join(cwd, '.git'));
  await writeFile(join(cwd, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  await writeLock(cwd, {});
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), []);
});

// --- lock file ---

test('a bare pull without a lock fails config_error without contacting HA', async () => {
  const { run, cwd, ha, fetch } = await setup();
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^config_error: no hactl-lock\.json here/);
  assert.match(result.stderr, /hactl sync pull <kind> <id>/);
  await assert.rejects(readFile(lockPath(cwd), 'utf8'), { code: 'ENOENT' });
  assert.equal(ha.urls.length, 0);
  assert.equal(fetch.requests.length, 0);
});

test('a push without a lock or item files fails config_error without contacting HA', async () => {
  const { run, cwd, ha, fetch } = await setup();
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^config_error: no hactl-lock\.json here/);
  assert.match(result.stderr, /hactl sync pull <kind> <id>/);
  await assert.rejects(readFile(lockPath(cwd), 'utf8'), { code: 'ENOENT' });
  assert.equal(ha.urls.length, 0);
  assert.equal(fetch.requests.length, 0);
});

test('a malformed lock fails config_error without contacting HA', async () => {
  const { run, cwd, ha, fetch } = await setup();
  /* eslint-disable no-await-in-loop -- Each malformed lock is checked on its own. */
  for (const body of [
    'not json',
    '[]',
    '{"snapshot": ["x"]}',
    // The previous flat format: no version.
    `{"automation": {"a": "${someHash}"}}`,
    '{"version": 1}',
    '{"version": 1, "items": ["a"]}',
    '{"version": 1, "items": {}, "extra": 1}',
    '{"version": 1, "items": {"bogus": {}}}',
    '{"version": 1, "items": {"automation": ["a", "a"]}}',
    '{"version": 1, "items": {"automation": "a"}}',
    `{"version": 1, "items": {"automation": {"a b": {"hash": "${someHash}"}}}}`,
    `{"version": 1, "items": {"automation": {"a": "deadbeef"}}}`,
    `{"version": 1, "items": {"automation": {"a": {"hash": "deadbeef"}}}}`,
    `{"version": 1, "items": {"automation": {"a": {"hash": "${someHash}", "other": 1}}}}`,
    `{"version": 1, "items": {"automation": {"a": {"hash": "${someHash}", "id": "x"}}}}`,
    `{"version": 1, "items": {"helper": {"input_boolean": {"hash": "${someHash}"}}}}`,
    `{"version": 1, "items": {"entity": {"light.kitchen": {"hash": "${someHash}"}}}}`,
    `{"version": 1, "items": {"entity": {"light.kitchen": {"hash": "${someHash}", "id": ""}}}}`
  ]) {
    await writeFile(lockPath(cwd), body);
    const result = await run(['sync', 'push']);
    assert.equal(result.exitCode, 1, body);
    assert.match(result.stderr, /^config_error: hactl-lock\.json/, body);
  }
  /* eslint-enable no-await-in-loop */
  assert.equal(ha.urls.length, 0);
  assert.equal(fetch.requests.length, 0);
});

test('a lock from a newer hactl fails config_error naming the version', async () => {
  const { run, cwd, ha, fetch } = await setup();
  await writeFile(lockPath(cwd), '{"version": 2, "items": {}}');
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^config_error: hactl-lock\.json version 2 is not supported/);
  assert.equal(ha.urls.length, 0);
  assert.equal(fetch.requests.length, 0);
});

// --- pull one ---

test('sync pull automation writes the file and adds it to the lock', async () => {
  const form = saveAsHa('automation', 'evening_lights', automationConfig);
  const configs = new Map<string, unknown>([['automation:evening_lights', form]]);
  const { run, cwd } = await setup(configs);
  const result = await run(['sync', 'pull', 'automation', 'evening_lights']);
  assert.equal(result.exitCode, 0, result.stderr);
  const file = await readFile(join(cwd, 'automations', 'evening_lights.yaml'), 'utf8');
  assert.match(file, /alias: Evening\n/);
  assert.match(file, /triggers:/);
  assert.deepEqual(await readLock(cwd), {
    automation: { evening_lights: { hash: configHash(form) } }
  });
});

test('sync pull component mirrors the live tree', async () => {
  const { run, cwd, ssh } = await setup();
  const live = remoteComponent({ 'a.py': 'alpha', 'sub/b.py': 'beta' });
  ssh.respond = () => ({ code: 0, stdout: live.manifestOut });
  assert.deepEqual((await run(['sync', 'pull', 'component', 'my_int', '--dry-run'])).json(), [
    { kind: 'component', id: 'my_int', operation: 'create', remote: 'added' }
  ]);
  assert.deepEqual(await readdir(cwd), []);
  assert.equal(ssh.calls.length, 1);
  ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  const result = await run(['sync', 'pull', 'component', 'my_int']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await readFile(join(cwd, 'custom_components', 'my_int', 'a.py'), 'utf8'), 'alpha');
  assert.equal(
    await readFile(join(cwd, 'custom_components', 'my_int', 'sub', 'b.py'), 'utf8'),
    'beta'
  );
  assert.deepEqual(await readLock(cwd), { component: { my_int: { hash: live.hash } } });
  const count = ssh.calls.length;
  await mkdir(join(cwd, 'custom_components', 'my_int', '__pycache__'));
  await writeFile(join(cwd, 'custom_components', 'my_int', '__pycache__', 'test.pyc'), 'ignored');
  assert.equal((await run(['sync', 'forget', 'component', 'my_int'])).exitCode, 0);
  assert.deepEqual(await readdir(join(cwd, 'custom_components')), []);
  assert.equal(ssh.calls.length, count);
});

test('sync pull quotes a string a YAML 1.1 parser reads as a sexagesimal number', async () => {
  const form = saveAsHa('automation', 'evening', {
    ...automationConfig,
    trigger: [{ platform: 'sun', event: 'sunset', offset: '0:00:00' }]
  });
  const { run, cwd } = await setup(new Map([['automation:evening', form]]));
  const result = await run(['sync', 'pull', 'automation', 'evening']);
  assert.equal(result.exitCode, 0, result.stderr);
  const text = await readFile(join(cwd, 'automations', 'evening.yaml'), 'utf8');
  assert.match(text, /offset: "0:00:00"\n/);
  assert.deepEqual(parse(text), form);
  assert.deepEqual(parse(text, { version: '1.1' }), form);
});

test('sync pull quotes a string a YAML 1.1 parser reads as a boolean', async () => {
  const form = saveAsHa('automation', 'evening', {
    ...automationConfig,
    condition: [{ condition: 'state', entity_id: 'light.kitchen', state: 'on' }]
  });
  const { run, cwd } = await setup(new Map([['automation:evening', form]]));
  const result = await run(['sync', 'pull', 'automation', 'evening']);
  assert.equal(result.exitCode, 0, result.stderr);
  const text = await readFile(join(cwd, 'automations', 'evening.yaml'), 'utf8');
  assert.match(text, /state: "on"\n/);
  assert.deepEqual(parse(text), form);
  assert.deepEqual(parse(text, { version: '1.1' }), form);
});

test('sync pull quotes a string only a YAML 1.2 parser reads as a number', async () => {
  const { run, cwd, store } = await setup();
  const form = { name: 'Code', initial: '0o12' };
  store.helpers.set('input_text.code', {
    id: 'code',
    domain: 'input_text',
    settings: { id: 'code', ...form }
  });
  const result = await run(['sync', 'pull', 'helper', 'input_text.code']);
  assert.equal(result.exitCode, 0, result.stderr);
  const text = await readFile(join(cwd, 'helpers', 'input_text.code.yaml'), 'utf8');
  assert.match(text, /initial: "0o12"\n/);
  assert.deepEqual(parse(text), form);
  assert.deepEqual(parse(text, { version: '1.1' }), form);
});

test('sync pull writes unambiguous strings, numbers and booleans plain', async () => {
  const form = saveAsHa('script', 'wake_up', {
    ...scriptConfig,
    sequence: [
      {
        action: 'light.turn_on',
        target: { entity_id: 'light.kitchen' },
        data: { name: 'kitchen', count: 12, flag: true }
      }
    ]
  });
  const { run, cwd } = await setup(new Map([['script:wake_up', form]]));
  const result = await run(['sync', 'pull', 'script', 'wake_up']);
  assert.equal(result.exitCode, 0, result.stderr);
  const text = await readFile(join(cwd, 'scripts', 'wake_up.yaml'), 'utf8');
  assert.match(text, /name: kitchen\n/);
  assert.match(text, /count: 12\n/);
  assert.match(text, /flag: true\n/);
  assert.deepEqual(parse(text), form);
  assert.deepEqual(parse(text, { version: '1.1' }), form);
});

// --- pull all ---

test('sync pull refreshes locked files and removes items HA no longer has', async () => {
  const configs = new Map<string, unknown>([
    ['script:wake_up', saveAsHa('script', 'wake_up', scriptConfig)]
  ]);
  const { run, cwd, store } = await setup(configs);
  store.helpers.set('input_boolean.guest_mode', {
    id: 'guest_mode',
    domain: 'input_boolean',
    settings: { id: 'guest_mode', name: 'Guest mode' }
  });
  await run(['sync', 'pull', 'script', 'wake_up']);
  await run(['sync', 'pull', 'helper', 'input_boolean.guest_mode']);
  // A UI edit on the script and the helper deleted in the UI.
  const edited = saveAsHa('script', 'wake_up', { ...scriptConfig, alias: 'Edited' });
  store.configs.set('script:wake_up', edited);
  store.helpers.delete('input_boolean.guest_mode');
  await mkdir(join(cwd, 'dashboards'), { recursive: true });
  await writeFile(join(cwd, 'dashboards', 'keep-board.yaml'), 'title: Keep\n');
  const before = await readFile(lockPath(cwd));
  assert.deepEqual((await run(['sync', 'pull', '--dry-run'])).json(), [
    { kind: 'script', id: 'wake_up', operation: 'update', remote: 'modified' },
    { kind: 'helper', id: 'input_boolean.guest_mode', operation: 'delete', remote: 'deleted' }
  ]);
  assert.deepEqual(await readFile(lockPath(cwd)), before);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    { kind: 'script', id: 'wake_up', operation: 'update', remote: 'modified' },
    { kind: 'helper', id: 'input_boolean.guest_mode', operation: 'delete', remote: 'deleted' }
  ]);
  const file = await readFile(join(cwd, 'scripts', 'wake_up.yaml'), 'utf8');
  assert.match(file, /alias: Edited\n/);
  // The gone helper's file and lock entry are removed.
  assert.deepEqual(await readdir(join(cwd, 'helpers')), []);
  // The unmanaged dashboard file is left untouched.
  assert.match(await readFile(join(cwd, 'dashboards', 'keep-board.yaml'), 'utf8'), /title: Keep/);
  assert.deepEqual(await readLock(cwd), { script: { wake_up: { hash: configHash(edited) } } });
});

// --- push ---

test('exact push validates selectors offline and never interprets an unknown item as removal', async () => {
  const { run, cwd, ha } = await setup();
  await writeLock(cwd, {});
  for (const result of await Promise.all(
    [
      ['energy', 'preferences'],
      ['statistic', 'foo'],
      ['script', '../escape']
    ].map((args) => run(['sync', 'push', ...args]))
  ))
    assert.equal(result.exitCode, 252, result.stderr);
  assert.match((await run(['sync', 'push', 'script', 'missing'])).stderr, /^not_found:/);
  assert.deepEqual((await run(['sync', 'push', 'script'])).json(), []);
  assert.deepEqual(ha.urls, []);
});

test('targeted push ignores unrelated conflicts and malformed files, and checkpoints only its item', async () => {
  const { run, cwd, store } = await setup(
    new Map([['script:other', saveAsHa('script', 'other', scriptConfig)]])
  );
  await mkdir(join(cwd, 'scripts'));
  const file = join(cwd, 'scripts/one.yaml');
  await writeFile(file, 'alias: One\nsequence: []');
  await writeFile(join(cwd, 'scripts/broken.yaml'), '[');
  const other = { hash: 'a'.repeat(64) };
  await writeLock(cwd, { script: { other } });
  const args = ['sync', 'push', 'script', 'one'];
  const preview = await run([...args, '--dry-run']);
  assert.partialDeepStrictEqual(preview.json(), [{ operation: 'create', id: 'one' }]);
  assert.equal(store.configs.has('script:one'), false);
  assert.equal((await run(args)).exitCode, 0);
  assert.deepEqual((await readLock(cwd))['script']?.['other'], other);
  assert.ok(!store.events.some((e) => e.includes('script:other')));
  assert.deepEqual((await run([...args, '--dry-run'])).json(), []);
  await rm(file);
  assert.partialDeepStrictEqual((await run([...args, '--dry-run'])).json(), [
    { operation: 'delete', id: 'one' }
  ]);
  assert.ok(store.configs.has('script:one'));
  assert.match((await run(['sync', 'push', 'script', 'other'])).stderr, /^conflict:/);
});

test('a selected file edited during validation invalidates both preview and execution', async () => {
  const { run, cwd, ha, store } = await setup();
  await mkdir(join(cwd, 'scripts'));
  const file = join(cwd, 'scripts/one.yaml');
  let edits = 0;
  ha.onCommand = (command) => {
    if (command === 'validate_config') writeFileSync(file, `sequence: []\n# edit ${++edits}\n`);
  };
  await writeFile(file, 'sequence: []\n');
  const args = ['sync', 'push', 'script', 'one', '--force'];
  for (const result of [await run([...args, '--dry-run']), await run(args)]) {
    assert.match(result.stderr, /^conflict: .*changed during sync/);
    assert.equal(result.stdout, '');
  }
  assert.equal(store.configs.size, 0);
  assert.deepEqual(await readdir(cwd), ['scripts']);
});

test('an unchanged consumer cannot hide a blocking dependency in the preview', async () => {
  const { run } = await setup(
    new Map([
      ['script:one', saveAsHa('script', 'one', { sequence: [{ action: 'script.missing' }] })]
    ])
  );
  assert.equal((await run(['sync', 'pull', 'script', 'one'])).exitCode, 0);
  const args = ['sync', 'push', 'script', 'one'];
  assert.partialDeepStrictEqual((await run([...args, '--dry-run'])).json(), [
    { operation: 'noop', issues: [{ target: { id: 'script.missing' } }] }
  ]);
  assert.match((await run(args)).stderr, /^not_found:/);
});

test('only providers selected for deployment satisfy new dependencies', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'helpers'));
  await mkdir(join(cwd, 'automations'));
  await writeFile(join(cwd, 'helpers/input_boolean.guest.yaml'), 'name: Guest');
  await writeFile(
    join(cwd, 'automations/guest.yaml'),
    'triggers: [{trigger: state, entity_id: input_boolean.guest}]\nactions: []'
  );
  const args = ['sync', 'push', 'automation', 'guest'];
  assert.partialDeepStrictEqual((await run([...args, '--dry-run'])).json(), [
    { issues: [{ path: 'triggers[0].entity_id', target: { id: 'input_boolean.guest' } }] }
  ]);
  assert.match((await run(args)).stderr, /^not_found:/);
  assert.equal(store.helpers.size, 0);
  assert.equal((await run(['sync', 'push', 'helper', 'input_boolean.guest'])).exitCode, 0);
  await rm(join(cwd, 'helpers/input_boolean.guest.yaml'));
  assert.equal((await run(args)).exitCode, 0);
  assert.equal(store.helpers.size, 1);
});

test('pull preview separates lock-only, unchanged and protected local changes', async () => {
  const { cwd, run } = await setup(
    new Map([['script:wake_up', saveAsHa('script', 'wake_up', scriptConfig)]])
  );
  const target = ['sync', 'pull', 'script', 'wake_up'];
  const file = join(cwd, 'scripts', 'wake_up.yaml');
  await mkdir(join(cwd, 'scripts'));
  await writeFile(file, JSON.stringify(scriptConfig));
  const row = { kind: 'script', id: 'wake_up' };
  assert.deepEqual((await run([...target, '--dry-run'])).json(), [
    { ...row, operation: 'lock', local: 'added', remote: 'added', same: true }
  ]);
  assert.deepEqual(await readdir(cwd), ['scripts']);
  await run(target);
  const preview = ['sync', 'pull', '--dry-run'];
  assert.deepEqual((await run(preview)).json(), []);
  await writeFile(file, 'alias: Local\nsequence: []\n');
  assert.deepEqual((await run(preview)).json(), [{ ...row, operation: 'skip', local: 'modified' }]);
  assert.match((await run([...target, '--dry-run'])).stderr, /^conflict/);
  assert.deepEqual((await run([...preview, '--force'])).json(), [
    { ...row, operation: 'update', local: 'modified' }
  ]);
  assert.match(await readFile(file, 'utf8'), /^alias: Local/);
});

test('a byte-only edit during pull prevents even a forced overwrite', async () => {
  const { run, cwd, fetch } = await setup(
    new Map([['script:wake_up', saveAsHa('script', 'wake_up', scriptConfig)]])
  );
  await mkdir(join(cwd, 'scripts'));
  const path = join(cwd, 'scripts', 'wake_up.yaml');
  const text = 'alias: Local\nsequence: []\n';
  await writeFile(path, text);
  const respond = fetch.respond;
  fetch.respond = (request) => {
    if (request.url.endsWith('/config/wake_up')) writeFileSync(path, '# new\n' + text);
    return respond(request);
  };
  const result = await run(['sync', 'pull', 'script', 'wake_up', '--force']);
  assert.match(result.stderr, /^conflict: .*changed during sync/);
  assert.equal(await readFile(path, 'utf8'), '# new\n' + text);
  assert.deepEqual(await readdir(cwd), ['scripts']);
});

test('push creates an unlocked file and locks the id', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'scripts'), { recursive: true });
  await writeFile(
    join(cwd, 'scripts', 'wake_up.yaml'),
    'alias: Wake up\nsequence:\n  - action: light.turn_on\n    target:\n      entity_id: light.kitchen\n'
  );
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    { kind: 'script', id: 'wake_up', operation: 'create', local: 'added' }
  ]);
  assert.ok(store.configs.has('script:wake_up'));
  assert.deepEqual(lockedIds(await readLock(cwd), 'script'), ['wake_up']);
});

test('a divergent takeover blocks the whole push unless explicitly forced', async () => {
  const liveEvening = saveAsHa('automation', 'evening', { ...automationConfig, alias: 'Old' });
  const configs = new Map<string, unknown>([
    ['automation:evening', liveEvening],
    ['script:take_over', saveAsHa('script', 'take_over', { ...scriptConfig, alias: 'Old' })]
  ]);
  const { run, cwd, store } = await setup(configs);
  await mkdir(join(cwd, 'automations'), { recursive: true });
  await writeFile(
    join(cwd, 'automations', 'evening.yaml'),
    'alias: Evening\ntriggers: []\nactions: []\n'
  );
  await mkdir(join(cwd, 'scripts'), { recursive: true });
  await writeFile(join(cwd, 'scripts', 'take_over.yaml'), 'alias: Taken\nsequence: []\n');
  await writeLock(cwd, { automation: { evening: configHash(liveEvening) } });
  const before = await readFile(lockPath(cwd));
  const blocked = await run(['sync', 'push']);
  assert.match(
    blocked.stderr,
    /^conflict: .*take_over.*exists in Home Assistant but is not tracked/
  );
  assert.match(blocked.stderr, /--force.*entire batch/);
  assert.deepEqual(await readFile(lockPath(cwd)), before);
  assert.ok(!store.events.some((event) => event.startsWith('POST')));
  const preview = await run(['sync', 'push', '--dry-run', '--force']);
  assert.partialDeepStrictEqual(preview.json(), [
    { id: 'take_over', local: 'added', remote: 'added' },
    { id: 'evening', local: 'modified' }
  ]);
  assert.doesNotMatch(preview.stdout, /conflict/);
  const result = await run(['sync', 'push', '--force']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    { kind: 'script', id: 'take_over', operation: 'update', local: 'added', remote: 'added' },
    { kind: 'automation', id: 'evening', operation: 'update', local: 'modified' }
  ]);
  assert.equal(
    (store.configs.get('automation:evening') as Record<string, unknown>)['alias'],
    'Evening'
  );
  assert.equal(
    (store.configs.get('script:take_over') as Record<string, unknown>)['alias'],
    'Taken'
  );
  const lock = await readLock(cwd);
  assert.deepEqual(lockedIds(lock, 'automation'), ['evening']);
  assert.deepEqual(lockedIds(lock, 'script'), ['take_over']);
});

test('push deletes a locked id whose file is gone', async () => {
  const form = saveAsHa('automation', 'evening', automationConfig);
  const configs = new Map<string, unknown>([['automation:evening', form]]);
  const { run, cwd, store } = await setup(configs);
  await writeLock(cwd, { automation: { evening: configHash(form) } });
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    { kind: 'automation', id: 'evening', operation: 'delete', local: 'deleted' }
  ]);
  assert.equal(store.configs.has('automation:evening'), false);
  assert.deepEqual(await readLock(cwd), {});
});

test('push never reads or changes items that are neither locked nor files', async () => {
  const configs = new Map<string, unknown>([
    ['automation:kitchen_motion', saveAsHa('automation', 'kitchen_motion', automationConfig)]
  ]);
  const { run, cwd, store } = await setup(configs);
  await writeLock(cwd, { automation: { evening_lights: someHash } });
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  const before = store.configs.get('automation:kitchen_motion');
  assert.deepEqual(store.configs.get('automation:kitchen_motion'), before);
  assert.equal(store.events.filter((event) => event.includes('kitchen_motion')).length, 0);
});

test('a lock entry removed by hand is no longer managed', async () => {
  const configs = new Map<string, unknown>([
    ['automation:evening', saveAsHa('automation', 'evening', automationConfig)]
  ]);
  const { run, cwd, store } = await setup(configs);
  // The file is gone and the lock no longer lists it: nothing to plan.
  await writeLock(cwd, {});
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), []);
  assert.ok(store.configs.has('automation:evening'));
});

test('push --dry-run prints the planned non-noop operations and changes nothing', async () => {
  const liveEvening = saveAsHa('automation', 'evening', { ...automationConfig, alias: 'Old' });
  const configs = new Map<string, unknown>([['automation:evening', liveEvening]]);
  const { run, cwd, store } = await setup(configs);
  await mkdir(join(cwd, 'automations'), { recursive: true });
  await writeFile(
    join(cwd, 'automations', 'evening.yaml'),
    'alias: Evening\ntriggers: []\nactions: []\n'
  );
  await mkdir(join(cwd, 'scripts'), { recursive: true });
  await writeFile(join(cwd, 'scripts', 'wake_up.yaml'), 'alias: Wake up\nsequence: []\n');
  await writeLock(cwd, { automation: { evening: configHash(liveEvening) } });
  const result = await run(['sync', 'push', '--dry-run']);
  assert.equal(result.exitCode, 0, result.stderr);
  const preview = result.json() as Record<string, unknown>[];
  assert.equal(preview.length, 2);
  assert.deepEqual(
    preview.map((entry) => [entry['kind'], entry['id'], entry['operation']]),
    [
      ['script', 'wake_up', 'create'],
      ['automation', 'evening', 'update']
    ]
  );
  assert.ok('diff' in preview[0]! && 'issues' in preview[0]!);
  // Nothing changed: no writes, no lock file.
  assert.equal(store.events.filter((event) => event.startsWith('POST')).length, 0);
  assert.equal(store.configs.has('script:wake_up'), false);
});

test('push creates helpers before the automation that references them', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'helpers'), { recursive: true });
  await writeFile(join(cwd, 'helpers', 'input_boolean.guest_mode.yaml'), 'name: Guest mode\n');
  await mkdir(join(cwd, 'automations'), { recursive: true });
  await writeFile(
    join(cwd, 'automations', 'guest.yaml'),
    'alias: Guest\ntrigger:\n  - platform: state\n    entity_id: input_boolean.guest_mode\naction:\n  - action: light.turn_on\n    target:\n      entity_id: light.kitchen\n'
  );
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  const order = store.events.filter(
    (event) => event === 'ws input_boolean/create' || event === 'POST automation:guest'
  );
  assert.deepEqual(order, ['ws input_boolean/create', 'POST automation:guest']);
  assert.ok(store.helpers.has('input_boolean.guest_mode'));
  assert.ok(store.configs.has('automation:guest'));
  const lock = await readLock(cwd);
  assert.deepEqual(lockedIds(lock, 'automation'), ['guest']);
  assert.deepEqual(lockedIds(lock, 'helper'), ['input_boolean.guest_mode']);
});

test('an unknown reference fails push before anything is written', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'helpers'));
  await writeFile(join(cwd, 'helpers/input_boolean.guest.yaml'), 'name: Guest');
  await mkdir(join(cwd, 'automations'), { recursive: true });
  await writeFile(
    join(cwd, 'automations', 'bad.yaml'),
    'alias: Bad\ntrigger:\n  - platform: state\n    entity_id: light.nonexistent\naction:\n  - action: light.turn_on\n    target:\n      entity_id: light.kitchen\n'
  );
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^not_found: entity "light\.nonexistent"/);
  assert.match(result.stderr, /allow-unknown-refs/);
  assert.equal(store.events.filter((event) => event.startsWith('POST')).length, 0);
  assert.equal(store.configs.has('automation:bad'), false);
  assert.equal(store.helpers.size, 0);
});

test('a failed registration read blocks the consumer even with the missing-reference override', async () => {
  const { run, cwd, ha, store } = await setup();
  await mkdir(join(cwd, 'helpers'));
  await mkdir(join(cwd, 'scripts'));
  await writeFile(join(cwd, 'helpers/input_boolean.guest.yaml'), 'name: Guest');
  await writeFile(
    join(cwd, 'scripts/caller.yaml'),
    'sequence: [{condition: state, entity_id: input_boolean.guest, state: "on"}]'
  );
  ha.onCommand = (cmd) => {
    if (cmd === 'get_states' && store.helpers.size) ha.failures[cmd] = 'denied';
  };
  const failed = await run(['sync', 'push', '--allow-unknown-refs']);
  assert.match(failed.stderr, /^ha_error: .*after 1 completed operation.*denied/);
  assert.equal(store.configs.has('script:caller'), false);
});

test('push --dry-run lists an unknown reference in issues', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'automations'), { recursive: true });
  await writeFile(
    join(cwd, 'automations', 'bad.yaml'),
    'alias: Bad\ntrigger:\n  - platform: state\n    entity_id: light.nonexistent\naction: []\n'
  );
  const result = await run(['sync', 'push', '--dry-run']);
  assert.equal(result.exitCode, 0, result.stderr);
  const preview = result.json() as Record<string, unknown>[];
  assert.equal(preview.length, 1);
  const issues = preview[0]!['issues'] as Record<string, unknown>[];
  assert.equal(issues.length, 1);
  assert.deepEqual(issues[0], {
    path: 'trigger[0].entity_id',
    target: { kind: 'entity', id: 'light.nonexistent' }
  });
  assert.equal(store.configs.has('automation:bad'), false);
});

test('push --allow-unknown-refs writes despite a missing reference', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'automations'), { recursive: true });
  await writeFile(
    join(cwd, 'automations', 'bad.yaml'),
    'alias: Bad\ntrigger:\n  - platform: state\n    entity_id: light.nonexistent\naction:\n  - action: light.turn_on\n    target:\n      entity_id: light.kitchen\n'
  );
  const result = await run(['sync', 'push', '--allow-unknown-refs']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(store.configs.has('automation:bad'));
});

/** A workspace with two helper changes and an automation whose actions HA rejects. */
async function invalidAutomationWorkspace(
  cwd: string,
  store: { configValidation: Record<string, unknown> }
): Promise<void> {
  store.configValidation['actions'] = {
    valid: false,
    error: "not a valid option at '[0].repeat.alias'",
    errors: [{ message: 'not a valid option', path: [0, 'repeat', 'alias'] }]
  };
  await mkdir(join(cwd, 'helpers'), { recursive: true });
  await writeFile(join(cwd, 'helpers', 'input_boolean.guest_mode.yaml'), 'name: Guest mode\n');
  await writeFile(
    join(cwd, 'helpers', 'input_number.level.yaml'),
    'name: Level\nmin: 0\nmax: 10\n'
  );
  await mkdir(join(cwd, 'automations'), { recursive: true });
  await writeFile(
    join(cwd, 'automations', 'bad.yaml'),
    'alias: Bad\ntriggers: []\nactions:\n  - repeat:\n      count: 2\n      sequence: []\n      alias: Misplaced\n  - action: light.turn_on\n    entity_id: light.nonexistent\n'
  );
  await writeLock(cwd, {});
}

test('a partial HA block validation is not a successful preflight', async () => {
  const { run, cwd, ha, store } = await setup();
  await mkdir(join(cwd, 'automations'));
  await writeFile(join(cwd, 'automations/example.yaml'), 'triggers: []\nactions: []');
  ha.results['validate_config'] = { triggers: { valid: true, error: null } };
  for (const result of [
    await run(['check', '--workspace']),
    await run(['sync', 'push', 'automation', 'example'])
  ]) {
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^ha_error: validate_config returned no result for actions/);
  }
  assert.equal(store.configs.size, 0);
});

test('workspace check collects independent parse, native and ownership failures without deploying', async () => {
  const { run, cwd, store } = await setup();
  await invalidAutomationWorkspace(cwd, store);
  await writeFile(join(cwd, 'helpers/input_number.level.yaml'), 'bad: [private');
  await writeFile(join(cwd, 'helpers/input_boolean.guest_mode.yaml'), 'not a mapping');
  store.configs.set('script:local', saveAsHa('script', 'local', scriptConfig));
  await mkdir(join(cwd, 'scripts'));
  await writeFile(join(cwd, 'scripts/local.yaml'), 'alias: Replacement\nsequence: []');
  const before = await readFile(lockPath(cwd), 'utf8');
  const args = ['check', '--workspace'];
  const result = await run(args);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /private|light.nonexistent/);
  assert.match(result.stdout, /at line \d+, column \d+/);
  const report = JSON.parse(result.stdout);
  assert.equal(report.checked, 4);
  assert.equal(report.valid, false);
  assert.partialDeepStrictEqual(report.issues, [
    { file: 'automations/bad.yaml', path: 'actions[0].repeat.alias', code: 'config_invalid' },
    { file: 'helpers/input_boolean.guest_mode.yaml', code: 'config_error' },
    { file: 'helpers/input_number.level.yaml', code: 'config_error' },
    { file: 'scripts/local.yaml', code: 'conflict' }
  ]);
  const strict = await run([...args, '--strict']);
  assert.equal(strict.stdout, '');
  assert.match(strict.stderr, /^config_invalid:.*automations\/bad.*scripts\/local/);
  assert.equal(await readFile(lockPath(cwd), 'utf8'), before);
  assert.equal(
    store.events.some((event) => /POST|check_config|\/(create|update|delete)$/.test(event)),
    false
  );
});

test('workspace checks unchanged dashboards against proposed providers and do not invent misses', async () => {
  const { run, cwd, store, ha } = await setup();
  store.dashboards.set('guest-room', {
    itemId: 'main',
    url_path: 'guest-room',
    title: 'Guest',
    mode: 'storage',
    icon: null,
    require_admin: false,
    show_in_sidebar: true,
    body: { views: [{ cards: [{ entity: 'input_boolean.guest' }] }] }
  });
  assert.equal((await run(['sync', 'pull', 'dashboard', 'guest-room'])).exitCode, 0);
  await mkdir(join(cwd, 'helpers'));
  const file = join(cwd, 'helpers/input_boolean.guest.yaml');
  const args = ['check', '--workspace', '--references'];
  await writeFile(file, 'name: Guest');
  assert.partialDeepStrictEqual((await run(args)).json(), {
    checked: 2,
    valid: true,
    issues: [],
    deferred: [
      {
        kind: 'dashboard',
        check: 'reference',
        reason: 'entity_registration',
        target: { kind: 'entity', id: 'input_boolean.guest' }
      }
    ]
  });
  assert.partialDeepStrictEqual((await run(['sync', 'push', '--dry-run'])).json(), [
    { kind: 'helper', operation: 'create' },
    {
      kind: 'dashboard',
      operation: 'noop',
      deferred: [{ path: 'views[0].cards[0].entity', target: { id: 'input_boolean.guest' } }]
    }
  ]);
  await writeFile(file, '[]');
  const blocked = JSON.parse((await run(args)).stdout);
  assert.equal(blocked.issues.length, 1);
  assert.partialDeepStrictEqual(blocked.deferred, [
    { kind: 'dashboard', reason: 'invalid_provider' }
  ]);
  await rm(file);
  assert.partialDeepStrictEqual((await run(args)).json(), {
    valid: false,
    issues: [
      {
        file: 'dashboards/guest-room.yaml',
        path: 'views[0].cards[0].entity',
        target: { kind: 'entity', id: 'input_boolean.guest' }
      }
    ]
  });
  ha.failures['lovelace/dashboards/list'] = { code: 'unauthorized', message: 'denied' };
  const failed = await run(args);
  assert.equal(failed.stdout, '');
  assert.equal(failed.exitCode, 1);
});

test('push fails config_invalid on an invalid automation before writing anything', async () => {
  const { run, cwd, store } = await setup();
  await invalidAutomationWorkspace(cwd, store);
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(
    result.stderr,
    /^config_invalid: automation "bad" is invalid: actions\[0\]\.repeat\.alias: not a valid option/
  );
  // Nothing was written and the lock is untouched.
  assert.equal(
    store.events.filter(
      (event) => event.startsWith('POST') || /\/(create|update|delete)$/.test(event)
    ).length,
    0
  );
  assert.equal(store.helpers.size, 0);
  assert.deepEqual(await readLock(cwd), {});
});

test('push --dry-run lists the automation validation errors', async () => {
  const { run, cwd, store } = await setup();
  await invalidAutomationWorkspace(cwd, store);
  const result = await run(['sync', 'push', '--dry-run']);
  assert.equal(result.exitCode, 0, result.stderr);
  const preview = result.json() as Record<string, unknown>[];
  const automation = preview.find((entry) => entry['kind'] === 'automation');
  assert.partialDeepStrictEqual(automation?.['issues'], [{ target: { id: 'light.nonexistent' } }]);
  assert.deepEqual(automation?.['errors'], [
    { path: 'actions[0].repeat.alias', message: 'not a valid option' }
  ]);
  const helper = preview.find((entry) => entry['kind'] === 'helper');
  assert.ok(helper !== undefined);
  assert.equal('errors' in helper, false);
  assert.equal(store.events.filter((event) => event.startsWith('POST')).length, 0);
  assert.deepEqual(await readLock(cwd), {});
});

test('push stops at the first failure, naming the item and the completed count', async () => {
  const { run, cwd, store, fetch } = await setup();
  const respond = fetch.respond;
  fetch.respond = (request) =>
    request.url.endsWith('/api/config/script/config/fails') && request.init?.method === 'POST'
      ? jsonResponse({ message: 'invalid config' }, 500)
      : respond(request);
  await mkdir(join(cwd, 'scripts'), { recursive: true });
  /* eslint-disable no-await-in-loop -- Files are written one at a time. */
  for (const id of ['a_first', 'fails', 'z_last']) {
    await writeFile(join(cwd, 'scripts', `${id}.yaml`), `alias: ${id}\nsequence: []\n`);
  }
  /* eslint-enable no-await-in-loop */
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /script "fails" after 1 completed operation\(s\)/);
  assert.ok(store.configs.has('script:a_first'));
  assert.equal(store.configs.has('script:z_last'), false);
  // The first create was already locked.
  assert.deepEqual(lockedIds(await readLock(cwd), 'script'), ['a_first']);
  assert.equal(result.stdout, '');
  fetch.respond = respond;
  store.events.length = 0;
  const retry = await run(['sync', 'push']);
  assert.equal(retry.exitCode, 0, retry.stderr);
  assert.deepEqual(
    store.events.filter((e) => e.startsWith('POST')),
    ['POST script:fails', 'POST script:z_last']
  );
  assert.deepEqual(lockedIds(await readLock(cwd), 'script'), ['a_first', 'fails', 'z_last']);
});

test('push rechecks a component and reports restartRequired', async () => {
  const { run, cwd, ssh, store } = await setup();
  const source = join(cwd, 'custom_components', 'my_int');
  await mkdir(source, { recursive: true });
  await writeFile(join(source, 'a.py'), 'new');
  const live = remoteComponent({ 'a.py': 'old', 'legacy.py': 'x' });
  const desired = remoteComponent({ 'a.py': 'new' });
  await writeLock(cwd, { component: { my_int: live.hash } });
  answerManifests(
    ssh,
    { code: 0, stdout: live.manifestOut },
    { code: 0, stdout: live.manifestOut },
    { code: 0, stdout: desired.manifestOut }
  );
  let uploaded: Buffer | undefined;
  ssh.respondBytes = (_command, input) => {
    if (input === undefined) return { code: 0, stdout: live.archive };
    uploaded = Buffer.from(input as Uint8Array);
    return { code: 0 };
  };
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    {
      kind: 'component',
      id: 'my_int',
      operation: 'update',
      local: 'modified',
      restartRequired: true
    }
  ]);
  const sent = new Map(parseTar(uploaded!).map((entry) => [entry.path, entry.bytes]));
  const manifest = sent.get('manifest')?.toString('utf8') ?? '';
  assert.doesNotMatch(manifest, /legacy\.py/);
  assert.equal(sent.get('files/a.py')?.toString('utf8'), 'new');
  assert.deepEqual(await readLock(cwd), { component: { my_int: { hash: desired.hash } } });
  // No reload or restart command went over the websocket.
  assert.equal(
    store.events.filter((event) => event.includes('reload') || event.includes('restart')).length,
    0
  );
});

for (const scenario of ['appeared', 'deleted', 'changed'] as const) {
  test(`even forced push stops when a script ${scenario} after planning`, async () => {
    const { cwd, run, store, fetch } = await setup();
    const key = 'script:sample';
    const path = join(cwd, 'scripts');
    await mkdir(path);
    await writeFile(join(path, 'sample.yaml'), 'alias: Local\nsequence: []\n');
    if (scenario !== 'appeared') store.configs.set(key, saveAsHa('script', 'sample', scriptConfig));
    const respond = fetch.respond;
    let reads = 0;
    fetch.respond = (request) => {
      if (
        request.url.endsWith('/script/config/sample') &&
        request.init?.method === 'GET' &&
        ++reads === 2
      ) {
        if (scenario === 'deleted') store.configs.delete(key);
        else
          store.configs.set(
            key,
            saveAsHa('script', 'sample', { ...scriptConfig, alias: 'Late change' })
          );
      }
      return respond(request);
    };
    const result = await run([
      'sync',
      'push',
      ...(scenario === 'changed' ? ['script', 'sample'] : []),
      '--force'
    ]);
    assert.match(result.stderr, /^conflict: .*after 0 completed.*after planning/);
    assert.equal(reads, 2);
    assert.ok(!store.events.some((e) => e.startsWith('POST')));
    assert.deepEqual(await readdir(cwd), ['scripts']);
  });
}

test('lost create reply is uncertain; retry adopts without a second write', async () => {
  const { run, cwd, store, fetch } = await setup();
  await mkdir(join(cwd, 'scripts'));
  await writeFile(join(cwd, 'scripts', 'sample.yaml'), 'alias: Local\nsequence: []\n');
  const respond = fetch.respond;
  fetch.respond = async (request) => {
    const response = await respond(request);
    if (request.init?.method === 'POST' && request.url.endsWith('/script/config/sample'))
      throw new TypeError('lost reply');
    return response;
  };
  const result = await run(['sync', 'push', 'script', 'sample']);
  assert.match(result.stderr, /^unreachable: .*outcome uncertain.*sync status/);
  assert.deepEqual(await readdir(cwd), ['scripts']);
  assert.deepEqual((await run(['sync', 'status'])).json(), [
    { kind: 'script', id: 'sample', local: 'added', remote: 'added', same: true }
  ]);
  assert.deepEqual((await run(['sync', 'push', 'script', 'sample'])).json(), [
    { kind: 'script', id: 'sample', operation: 'lock', local: 'added', remote: 'added', same: true }
  ]);
  assert.equal(store.events.filter((e) => e === 'POST script:sample').length, 1);
  assert.deepEqual(lockedIds(await readLock(cwd), 'script'), ['sample']);
});

test('a component delete blocked by an integration entry fails the whole push', async () => {
  const { run, cwd, ssh, ha } = await setup();
  const live = remoteComponent({ 'a.py': 'x' });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  ha.results['config_entries/get'] = [{ domain: 'my_int', entry_id: '01ENTRY', title: 'My int' }];
  await writeLock(cwd, { component: { my_int: live.hash } });
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /conflict/);
  assert.match(result.stderr, /my_int/);
  assert.equal(ssh.calls.filter((call) => call.input !== undefined).length, 0);
});

test('a targeted pull refuses to replace a locally edited file', async () => {
  const configs = new Map<string, unknown>([
    ['script:wake_up', saveAsHa('script', 'wake_up', scriptConfig)]
  ]);
  const { run, cwd, store } = await setup(configs);
  await run(['sync', 'pull', 'script', 'wake_up']);
  store.configs.set(
    'script:wake_up',
    saveAsHa('script', 'wake_up', { ...scriptConfig, alias: 'Edited in HA' })
  );
  const file = join(cwd, 'scripts', 'wake_up.yaml');
  await writeFile(file, 'alias: Edited locally\nsequence: []\n');
  const lockBefore = await readFile(lockPath(cwd), 'utf8');
  const result = await run(['sync', 'pull', 'script', 'wake_up']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /conflict/);
  assert.match(result.stderr, /scripts\/wake_up\.yaml/);
  assert.match(result.stderr, /outside the workspace and retry.*--force.*discard/);
  // File and lock entry are untouched.
  assert.equal(await readFile(file, 'utf8'), 'alias: Edited locally\nsequence: []\n');
  assert.equal(await readFile(lockPath(cwd), 'utf8'), lockBefore);
});

test('a targeted pull --force replaces a locally edited file', async () => {
  const configs = new Map<string, unknown>([
    ['script:wake_up', saveAsHa('script', 'wake_up', scriptConfig)]
  ]);
  const { run, cwd, store } = await setup(configs);
  await run(['sync', 'pull', 'script', 'wake_up']);
  const edited = saveAsHa('script', 'wake_up', { ...scriptConfig, alias: 'Edited in HA' });
  store.configs.set('script:wake_up', edited);
  const file = join(cwd, 'scripts', 'wake_up.yaml');
  await writeFile(file, 'alias: Edited locally\nsequence: []\n');
  const result = await run(['sync', 'pull', '--force', 'script', 'wake_up']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(await readFile(file, 'utf8'), /alias: Edited in HA\n/);
  assert.deepEqual(await readLock(cwd), { script: { wake_up: { hash: configHash(edited) } } });
});

test('sync pull lists locally edited files as skipped', async () => {
  const configs = new Map<string, unknown>([
    ['automation:evening', saveAsHa('automation', 'evening', automationConfig)],
    ['script:wake_up', saveAsHa('script', 'wake_up', scriptConfig)]
  ]);
  const { run, cwd, store } = await setup(configs);
  await run(['sync', 'pull', 'automation', 'evening']);
  await run(['sync', 'pull', 'script', 'wake_up']);
  // One edited file whose item is gone from HA, one still live but also edited there.
  store.configs.delete('automation:evening');
  store.configs.set(
    'script:wake_up',
    saveAsHa('script', 'wake_up', { ...scriptConfig, alias: 'Edited in HA' })
  );
  const file = join(cwd, 'automations', 'evening.yaml');
  await writeFile(file, 'alias: Edited locally\ntrigger: []\naction: []\n');
  await writeFile(join(cwd, 'scripts', 'wake_up.yaml'), 'alias: Edited locally\nsequence: []\n');
  const lockBefore = await readFile(lockPath(cwd), 'utf8');
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    { kind: 'automation', id: 'evening', operation: 'skip', local: 'modified', remote: 'deleted' },
    { kind: 'script', id: 'wake_up', operation: 'skip', local: 'modified', remote: 'modified' }
  ]);
  assert.equal(await readFile(file, 'utf8'), 'alias: Edited locally\ntrigger: []\naction: []\n');
  assert.equal(await readFile(lockPath(cwd), 'utf8'), lockBefore);
});

test('a commented file stays byte-identical across a pull', async () => {
  const configs = new Map<string, unknown>([
    ['automation:evening', saveAsHa('automation', 'evening', automationConfig)]
  ]);
  const { run, cwd } = await setup(configs);
  await run(['sync', 'pull', 'automation', 'evening']);
  const file = join(cwd, 'automations', 'evening.yaml');
  const commented = `${await readFile(file, 'utf8')}# Runs at dusk.\n`;
  await writeFile(file, commented);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), []);
  assert.equal(await readFile(file, 'utf8'), commented);
});

test('a reformatted file is replaced when it differs only in style', async () => {
  const configs = new Map<string, unknown>([
    ['script:wake_up', saveAsHa('script', 'wake_up', scriptConfig)]
  ]);
  const { run, cwd, store } = await setup(configs);
  await run(['sync', 'pull', 'script', 'wake_up']);
  const file = join(cwd, 'scripts', 'wake_up.yaml');
  // Same content, different style: indented list plus a comment.
  await writeFile(
    file,
    '# Hand-formatted.\nalias: Wake up\nsequence:\n    -   action: light.turn_on\n        target:\n            entity_id: light.kitchen\n'
  );
  const edited = saveAsHa('script', 'wake_up', { ...scriptConfig, alias: 'Edited in HA' });
  store.configs.set('script:wake_up', edited);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    { kind: 'script', id: 'wake_up', operation: 'update', remote: 'modified' }
  ]);
  assert.match(await readFile(file, 'utf8'), /alias: Edited in HA\n/);
  assert.deepEqual(await readLock(cwd), { script: { wake_up: { hash: configHash(edited) } } });
});

async function divergentAutomation() {
  const configs = new Map<string, unknown>([
    ['automation:evening', saveAsHa('automation', 'evening', automationConfig)]
  ]);
  const { run, cwd, store } = await setup(configs);
  const pulled = await run(['sync', 'pull', 'automation', 'evening']);
  assert.equal(pulled.exitCode, 0, pulled.stderr);
  store.configs.set(
    'automation:evening',
    saveAsHa('automation', 'evening', { ...automationConfig, alias: 'Edited in HA' })
  );
  const file = join(cwd, 'automations', 'evening.yaml');
  await writeFile(file, 'alias: Edited locally\ntrigger: []\naction: []\n');
  return { run, cwd, store, file };
}

test('push refuses to write over an automation edited in the UI', async () => {
  const { run, cwd, store, file } = await divergentAutomation();
  const lockBefore = await readFile(lockPath(cwd), 'utf8');
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /conflict/);
  assert.match(result.stderr, /automation "evening"/);
  assert.match(result.stderr, /--force/);
  // Nothing changed in HA, the file, or the lock.
  assert.equal(
    (store.configs.get('automation:evening') as Record<string, unknown>)['alias'],
    'Edited in HA'
  );
  assert.equal(await readFile(file, 'utf8'), 'alias: Edited locally\ntrigger: []\naction: []\n');
  assert.equal(await readFile(lockPath(cwd), 'utf8'), lockBefore);
});

test('push refuses to delete a script edited in the UI', async () => {
  const configs = new Map<string, unknown>([
    ['script:wake_up', saveAsHa('script', 'wake_up', scriptConfig)]
  ]);
  const { run, cwd, store } = await setup(configs);
  await run(['sync', 'pull', 'script', 'wake_up']);
  store.configs.set(
    'script:wake_up',
    saveAsHa('script', 'wake_up', { ...scriptConfig, alias: 'Edited in HA' })
  );
  await rm(join(cwd, 'scripts', 'wake_up.yaml'));
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /conflict/);
  assert.match(result.stderr, /script "wake_up"/);
  assert.ok(store.configs.has('script:wake_up'));
  assert.deepEqual(lockedIds(await readLock(cwd), 'script'), ['wake_up']);
});

test('push leaves a helper deleted in the UI alone and --force re-creates it', async () => {
  const { run, cwd, store } = await setup();
  store.helpers.set('input_boolean.guest_mode', {
    id: 'guest_mode',
    domain: 'input_boolean',
    settings: { id: 'guest_mode', name: 'Guest mode' }
  });
  await run(['sync', 'pull', 'helper', 'input_boolean.guest_mode']);
  store.helpers.delete('input_boolean.guest_mode');
  const result = await run(['sync', 'push']);
  assert.deepEqual(result.json(), [
    { kind: 'helper', id: 'input_boolean.guest_mode', operation: 'skip', remote: 'deleted' }
  ]);
  assert.equal(store.helpers.has('input_boolean.guest_mode'), false);
  assert.deepEqual(lockedIds(await readLock(cwd), 'helper'), ['input_boolean.guest_mode']);
  const forced = await run(['sync', 'push', '--force']);
  assert.equal(forced.exitCode, 0, forced.stderr);
  assert.equal(store.helpers.has('input_boolean.guest_mode'), true);
});

test('push --force writes over an automation edited in the UI', async () => {
  const { run, cwd, store } = await divergentAutomation();
  const result = await run(['sync', 'push', '--force']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    {
      kind: 'automation',
      id: 'evening',
      operation: 'update',
      local: 'modified',
      remote: 'modified'
    }
  ]);
  assert.equal(
    (store.configs.get('automation:evening') as Record<string, unknown>)['alias'],
    'Edited locally'
  );
  const lock = await readLock(cwd);
  assert.deepEqual(lockedIds(lock, 'automation'), ['evening']);
});

test('a same edit on both sides stays a noop and re-locks the new hash', async () => {
  const configs = new Map<string, unknown>([
    ['automation:evening', saveAsHa('automation', 'evening', automationConfig)]
  ]);
  const { run, cwd, store } = await setup(configs);
  await run(['sync', 'pull', 'automation', 'evening']);
  const same = saveAsHa('automation', 'evening', { ...automationConfig, alias: 'Both' });
  store.configs.set('automation:evening', same);
  await writeFile(
    join(cwd, 'automations', 'evening.yaml'),
    'alias: Both\ntrigger:\n  - platform: state\n    entity_id: light.kitchen\naction:\n  - action: light.turn_on\n    target:\n      entity_id: light.kitchen\n'
  );
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    {
      kind: 'automation',
      id: 'evening',
      operation: 'lock',
      local: 'modified',
      remote: 'modified',
      same: true
    }
  ]);
  // The lock now records the shared state, so a later push does not flag it.
  const lock = await readLock(cwd);
  assert.deepEqual(lock['automation']?.['evening'], { hash: configHash(same) });
});

test('push --dry-run marks a conflicting operation with conflict: true', async () => {
  const { run, cwd, store } = await divergentAutomation();
  const lockBefore = await readFile(lockPath(cwd), 'utf8');
  const result = await run(['sync', 'push', '--dry-run']);
  assert.equal(result.exitCode, 0, result.stderr);
  const preview = result.json() as Record<string, unknown>[];
  assert.equal(preview.length, 1);
  assert.equal(preview[0]!['conflict'], true);
  assert.equal(preview[0]!['operation'], 'update');
  assert.equal(await readFile(lockPath(cwd), 'utf8'), lockBefore);
  assert.equal(store.events.filter((event) => event.startsWith('POST')).length, 0);
});

test('pull then push is all noops and a bare pull skips nothing', async () => {
  const configs = new Map<string, unknown>([
    ['automation:evening', saveAsHa('automation', 'evening', automationConfig)],
    ['script:wake_up', saveAsHa('script', 'wake_up', scriptConfig)],
    ['scene:party', saveAsHa('scene', 'party', sceneConfig)]
  ]);
  const { run, ssh, store } = await setup(configs);
  store.helpers.set('input_boolean.guest_mode', {
    id: 'guest_mode',
    domain: 'input_boolean',
    settings: { id: 'guest_mode', name: 'Guest mode' }
  });
  store.dashboards.set('board', {
    itemId: 'board-item',
    url_path: 'board',
    title: 'Board',
    icon: null,
    require_admin: false,
    show_in_sidebar: true,
    mode: 'storage',
    body: { views: [{ title: 'Home' }] }
  });
  const live = remoteComponent({ 'a.py': 'alpha', 'sub/b.py': 'beta' });
  answerManifests(
    ssh,
    { code: 0, stdout: live.manifestOut },
    { code: 0, stdout: live.manifestOut },
    { code: 0, stdout: live.manifestOut }
  );
  ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  const targets: [string, string][] = [
    ['automation', 'evening'],
    ['script', 'wake_up'],
    ['scene', 'party'],
    ['helper', 'input_boolean.guest_mode'],
    ['dashboard', 'board'],
    ['component', 'my_int']
  ];
  /* eslint-disable no-await-in-loop -- Sequential pulls build the workspace. */
  for (const [kind, id] of targets) {
    const pulled = await run(['sync', 'pull', kind, id]);
    assert.equal(pulled.exitCode, 0, `${kind}: ${pulled.stderr}`);
  }
  /* eslint-enable no-await-in-loop */
  const pushed = await run(['sync', 'push']);
  assert.equal(pushed.exitCode, 0, pushed.stderr);
  assert.deepEqual(pushed.json(), []);
  const pulled = await run(['sync', 'pull']);
  assert.equal(pulled.exitCode, 0, pulled.stderr);
  assert.deepEqual(pulled.json(), []);
  // The second pull matched the manifest, so the tree was fetched only once.
  assert.equal(ssh.calls.filter((call) => call.command.includes('tar -cf -')).length, 1);
});

// --- registry sync kinds ---

test('an entity file whose name is not an entity id fails config_error without contacting HA', async () => {
  const { run, cwd, ha, fetch } = await setup();
  await mkdir(join(cwd, 'entities'), { recursive: true });
  await writeFile(join(cwd, 'entities', 'kitchen.yaml'), 'name: Kitchen\n');
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^config_error: "entities\/kitchen\.yaml"/);
  assert.equal(fetch.requests.length, 0);
  assert.equal(ha.urls.length, 0);
});

test('push writes floors, labels, areas, helpers and their entities in order', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'floors'), { recursive: true });
  await writeFile(join(cwd, 'floors', 'loft.yaml'), 'name: Loft\n');
  await mkdir(join(cwd, 'labels'), { recursive: true });
  await writeFile(join(cwd, 'labels', 'quiet.yaml'), 'name: Quiet\n');
  await mkdir(join(cwd, 'areas'), { recursive: true });
  await writeFile(
    join(cwd, 'areas', 'office.yaml'),
    'name: Office\nfloor: loft\nlabels:\n  - quiet\n'
  );
  await mkdir(join(cwd, 'helpers'), { recursive: true });
  await writeFile(join(cwd, 'helpers', 'input_boolean.guest_mode.yaml'), 'name: Guest mode\n');
  await mkdir(join(cwd, 'entities'), { recursive: true });
  await writeFile(
    join(cwd, 'entities', 'input_boolean.guest_mode.yaml'),
    'area: office\nlabels:\n  - quiet\n'
  );
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  const writes = store.events.filter((event) =>
    /config\/(floor|label|area|entity)_registry\/(create|update)|input_boolean\/create/.test(event)
  );
  assert.deepEqual(writes, [
    'ws config/floor_registry/create',
    'ws config/label_registry/create',
    'ws config/area_registry/create',
    'ws input_boolean/create',
    'ws config/entity_registry/update'
  ]);
  const entity = store.entities.find((e) => e['entity_id'] === 'input_boolean.guest_mode');
  assert.equal(entity?.['area_id'], 'office');
  assert.deepEqual(entity?.['labels'], ['quiet']);
  const lock = await readLock(cwd);
  assert.deepEqual(lockedIds(lock, 'entity'), ['input_boolean.guest_mode']);
  assert.equal(typeof lock['entity']?.['input_boolean.guest_mode']?.['id'], 'string');
});

test('apply and push converge on the same form after removing a field', async () => {
  const { run, cwd, store } = await setup();
  await run(['sync', 'pull', 'entity', 'sensor.hall_temp']);
  const file = join(cwd, 'entities', 'sensor.hall_temp.yaml');
  const before = await readFile(file, 'utf8');
  assert.match(before, /name: Hall temperature\n/);
  const edited = before.replace('name: Hall temperature\n', '');
  await writeFile(file, edited);
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  const entry = store.entities.find((e) => e['entity_id'] === 'sensor.hall_temp');
  assert.equal(entry?.['name'], undefined);
  const other = await setup();
  const applied = await other.run(['apply', 'entity', 'sensor.hall_temp', '--file', '-'], edited);
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.equal(
    (await readLock(cwd))['entity']?.['sensor.hall_temp']?.hash,
    JSON.parse(applied.stdout).hash
  );
});

test('entityId in a sync file fails config_error without contacting HA', async () => {
  const { run, cwd, ha, fetch } = await setup();
  await mkdir(join(cwd, 'entities'), { recursive: true });
  await writeFile(join(cwd, 'entities', 'light.lamp.yaml'), 'entityId: light.reading_lamp\n');
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /config_error: "entities\/light\.lamp\.yaml" sets entityId/);
  assert.match(result.stderr, /hactl apply entity/);
  assert.match(result.stderr, /hactl sync pull/);
  assert.equal(fetch.requests.length, 0);
  assert.equal(ha.urls.length, 0);
});

test('sync pull entity writes the file and locks it with its registry id', async () => {
  const { run, cwd } = await setup();
  const result = await run(['sync', 'pull', 'entity', 'sensor.hall_temp']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    { kind: 'entity', id: 'sensor.hall_temp', operation: 'create', remote: 'added' }
  ]);
  const file = parse(
    await readFile(join(cwd, 'entities', 'sensor.hall_temp.yaml'), 'utf8')
  ) as Record<string, unknown>;
  assert.deepEqual(file, {
    name: 'Hall temperature',
    icon: null,
    area: 'hall',
    labels: [],
    aliases: [],
    hidden: false,
    disabled: false
  });
  const lock = await readLock(cwd);
  const entry = lock['entity']?.['sensor.hall_temp'];
  assert.equal(entry?.['id'], 'e2');
  assert.match(String(entry?.['hash']), /^[0-9a-f]{64}$/);
});

test('sync pull device writes the file and locks it', async () => {
  const { run, cwd } = await setup();
  const result = await run(['sync', 'pull', 'device', 'dev-kitchen']);
  assert.equal(result.exitCode, 0, result.stderr);
  const file = parse(await readFile(join(cwd, 'devices', 'dev-kitchen.yaml'), 'utf8')) as Record<
    string,
    unknown
  >;
  assert.deepEqual(file, { name: null, area: 'kitchen', labels: [], disabled: false });
  assert.deepEqual(lockedIds(await readLock(cwd), 'device'), ['dev-kitchen']);
});

test('pull writes every field of a registry item in a fixed order', async () => {
  const { run, cwd } = await setup();
  const expected = {
    'floors/attic': 'name: Attic\nlevel: null\nicon: mdi:home-roof\naliases:\n  - loft\n',
    'labels/night': 'name: Night\ndescription: Used at night\ncolor: blue\nicon: null\n',
    'areas/kitchen':
      'name: Kitchen\nfloor: null\nicon: null\naliases: []\nlabels: []\ntemperatureEntity: null\nhumidityEntity: null\n',
    'entities/sensor.unused':
      'name: null\nicon: null\narea: null\nlabels: []\naliases: []\nhidden: false\ndisabled: integration\n'
  };
  await run(['sync', 'pull', 'floor', 'attic']);
  await run(['sync', 'pull', 'label', 'night']);
  await run(['sync', 'pull', 'area', 'kitchen']);
  await run(['sync', 'pull', 'entity', 'sensor.unused']);
  for (const [path, text] of Object.entries(expected))
    // eslint-disable-next-line no-await-in-loop -- Name the first file that differs.
    assert.equal(await readFile(join(cwd, `${path}.yaml`), 'utf8'), text, path);
});

test('a workspace from before complete files stays unchanged, except where a setting was missing', async () => {
  const { run, cwd, store } = await setup();
  store.labels.push({ label_id: 'lights', name: 'Lights' });
  store.areas.find((a) => a['area_id'] === 'hall')!['temperature_entity_id'] = 'sensor.hall_temp';
  const files = {
    'entities/light.kitchen': 'labels: [lights]\naliases: []\n',
    'entities/sensor.unused': 'labels: []\naliases: []\n',
    'areas/hall': 'name: Hall\nfloor: ground\naliases: []\nlabels: []\n'
  };
  const hash = (path: keyof typeof files) => ({ hash: configHash(parse(files[path])) });
  await mkdir(join(cwd, 'entities'));
  await mkdir(join(cwd, 'areas'));
  for (const [path, text] of Object.entries(files))
    // eslint-disable-next-line no-await-in-loop -- A few small files.
    await writeFile(join(cwd, `${path}.yaml`), text);
  const id = (entity: string) =>
    String(store.entities.find((e) => e['entity_id'] === entity)!['id']);
  await writeLock(cwd, {
    area: { hall: hash('areas/hall') },
    entity: {
      'light.kitchen': { ...hash('entities/light.kitchen'), id: id('light.kitchen') },
      'sensor.unused': { ...hash('entities/sensor.unused'), id: id('sensor.unused') }
    }
  });
  const changed = [
    { kind: 'area', id: 'hall', operation: 'skip', remote: 'modified' },
    { kind: 'entity', id: 'sensor.unused', operation: 'skip', remote: 'modified' }
  ];
  assert.deepEqual((await run(['sync', 'push'])).json(), changed);
  assert.deepEqual(
    (await run(['sync', 'pull'])).json(),
    changed.map((row) => Object.assign({}, row, { operation: 'update' }))
  );
  assert.equal(
    await readFile(join(cwd, 'entities/light.kitchen.yaml'), 'utf8'),
    files['entities/light.kitchen']
  );
  assert.match(
    await readFile(join(cwd, 'areas/hall.yaml'), 'utf8'),
    /temperatureEntity: sensor\.hall_temp/
  );
  assert.deepEqual((await run(['sync', 'status'])).json(), []);
});

test('changing integration to false in a pulled file enables the entity on push', async () => {
  const { run, cwd, store } = await setup();
  const entity = store.entities.find((e) => e['entity_id'] === 'sensor.unused')!;
  store.entries.find((e) => e['entry_id'] === entity['config_entry_id'])!['supports_unload'] =
    false;
  await run(['sync', 'pull', 'entity', 'sensor.unused']);
  assert.deepEqual((await run(['sync', 'push'])).json(), []);
  const path = join(cwd, 'entities/sensor.unused.yaml');
  const text = await readFile(path, 'utf8');
  await writeFile(path, text.replace('disabled: integration', 'disabled: false'));
  assert.deepEqual((await run(['sync', 'push'])).json(), [
    {
      kind: 'entity',
      id: 'sensor.unused',
      operation: 'update',
      local: 'modified',
      restartRequired: true
    }
  ]);
  assert.equal(entity['disabled_by'] ?? null, null);
  // Switching off its config entry must not turn into a change of the file.
  entity['disabled_by'] = 'config_entry';
  assert.deepEqual((await run(['sync', 'status'])).json(), []);
});

test('a targeted pull of an entity without a registry entry fails not_found with a hint', async () => {
  const { run } = await setup();
  const result = await run(['sync', 'pull', 'entity', 'sensor.nothing']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^not_found: entity "sensor\.nothing"/);
  assert.match(result.stderr, /unique ID/);
});

test('a pulled floor, label, area, device and entity push back unchanged', async () => {
  const { run, store } = await setup();
  const targets: [string, string][] = [
    ['floor', 'attic'],
    ['label', 'night'],
    ['area', 'kitchen'],
    ['device', 'dev-kitchen'],
    ['entity', 'sensor.hall_temp']
  ];
  /* eslint-disable no-await-in-loop -- Sequential pulls build the workspace. */
  for (const [kind, id] of targets) {
    const pulled = await run(['sync', 'pull', kind, id]);
    assert.equal(pulled.exitCode, 0, `${kind}: ${pulled.stderr}`);
  }
  /* eslint-enable no-await-in-loop */
  const pushed = await run(['sync', 'push']);
  assert.equal(pushed.exitCode, 0, pushed.stderr);
  assert.deepEqual(pushed.json(), []);
  assert.equal(
    store.events.filter((event) => /\/(create|update|delete|remove)$/.test(event)).length,
    0
  );
});

// --- push references ---

test('an entity file may reference an area the same push creates', async () => {
  const { run, cwd, store } = await setup();
  await run(['sync', 'pull', 'entity', 'sensor.hall_temp']);
  await mkdir(join(cwd, 'areas'), { recursive: true });
  await writeFile(join(cwd, 'areas', 'office.yaml'), 'name: Office\n');
  await writeFile(
    join(cwd, 'entities', 'sensor.hall_temp.yaml'),
    'name: Hall temperature\narea: office\n'
  );
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  const writes = store.events.filter((event) =>
    /config\/(area|entity)_registry\/(create|update)/.test(event)
  );
  assert.deepEqual(writes, ['ws config/area_registry/create', 'ws config/entity_registry/update']);
  const entity = store.entities.find((e) => e['entity_id'] === 'sensor.hall_temp');
  assert.equal(entity?.['area_id'], 'office');
  assert.deepEqual(lockedIds(await readLock(cwd), 'area'), ['office']);
});

test('push fails when a file still references an area it deletes', async () => {
  const { run, cwd, store } = await setup();
  store.areas.push({ area_id: 'office', name: 'Office', aliases: [], labels: [], floor_id: null });
  store.entities.push({
    entity_id: 'light.desk',
    platform: 'hue',
    unique_id: 'desk-1',
    id: 'e9',
    area_id: 'office',
    labels: [],
    aliases: []
  });
  await mkdir(join(cwd, 'entities'), { recursive: true });
  await writeFile(join(cwd, 'entities', 'light.desk.yaml'), 'area: office\n');
  // A real lock entry for the area: pull it, then delete its file.
  await run(['sync', 'pull', 'area', 'office']);
  await rm(join(cwd, 'areas', 'office.yaml'));
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^not_found: area "office" referenced at area does not exist/);
  assert.equal(
    store.areas.some((a) => a['area_id'] === 'office'),
    true
  );
  assert.equal(
    store.events.filter((event) => /registry\/(delete|remove|update)/.test(event)).length,
    0
  );
});

test('new providers defer runtime references but the script service is known', async () => {
  const { run, cwd, store } = await setup();
  const helper = 'input_boolean.guest';
  const script = 'script.remind';
  await mkdir(join(cwd, 'helpers'));
  await mkdir(join(cwd, 'scripts'));
  await writeFile(join(cwd, `helpers/${helper}.yaml`), 'name: Guest');
  await writeFile(join(cwd, 'scripts/remind.yaml'), 'sequence: []');
  await writeFile(
    join(cwd, 'scripts/caller.yaml'),
    `sequence: [{action: ${script}}, {action: light.turn_on, target: {entity_id: [${helper}, ${script}]}}]`
  );
  const check = ['check', '--workspace', '--references'];
  assert.partialDeepStrictEqual((await run(check)).json(), {
    valid: true,
    issues: [],
    deferred: [
      { reason: 'entity_registration', target: { id: helper } },
      { reason: 'entity_registration', target: { id: script } }
    ]
  });
  const proposed = JSON.parse((await run(['sync', 'push', '--dry-run'])).stdout);
  assert.deepEqual(
    proposed.map((row: { id: string }) => row.id),
    [helper, 'remind', 'caller']
  );
  assert.deepEqual(
    proposed[2].deferred,
    [helper, script].map((id, i) => ({
      path: `sequence[1].target.entity_id[${i}]`,
      target: { kind: 'entity', id },
      reason: 'entity_registration'
    }))
  );
  assert.deepEqual(proposed[2].issues, []);
  store.helpers.set(helper, {
    domain: 'input_boolean',
    id: 'guest',
    settings: { id: 'guest', name: 'Guest' }
  });
  store.configs.set('script:remind', { sequence: [] });
  assert.partialDeepStrictEqual((await run(check)).json(), {
    valid: false,
    issues: [{ target: { id: helper } }, { target: { id: script } }]
  });
  const preview = JSON.parse((await run(['sync', 'push', '--dry-run'])).stdout);
  assert.deepEqual(
    preview
      .find((row: { id: string }) => row.id === 'caller')
      .issues.map((issue: { target: { id: string } }) => issue.target.id),
    [helper, script]
  );
});

test('a different runtime ID stops the consumer after checkpointing the helper', async () => {
  const { run, cwd, store, ha } = await setup();
  await mkdir(join(cwd, 'helpers'));
  await mkdir(join(cwd, 'scripts'));
  const id = 'input_boolean.guest';
  await writeFile(join(cwd, `helpers/${id}.yaml`), 'name: Guest');
  const file = join(cwd, 'scripts/caller.yaml');
  await writeFile(file, `sequence: [{condition: state, entity_id: ${id}, state: "on"}]`);
  const actual = 'input_boolean.visitors';
  ha.onCommand = () => {
    const entry = store.entities.find((row) => row['entity_id'] === id);
    if (entry) entry['entity_id'] = actual;
  };
  const result = await run(['sync', 'push', '--force']);
  assert.match(result.stderr, /^not_found: .*after 1 completed operation.*input_boolean\.guest/);
  assert.equal(store.configs.has('script:caller'), false);
  assert.deepEqual(lockedIds(await readLock(cwd), 'helper'), [id]);
  assert.deepEqual(lockedIds(await readLock(cwd), 'script'), []);
  await writeFile(file, `sequence: [{condition: state, entity_id: ${actual}, state: "on"}]`);
  assert.equal((await run(['sync', 'push'])).exitCode, 0);
});

test('a script can register a different entity before a same-kind consumer', async () => {
  const { run, cwd, store, ha } = await setup();
  await mkdir(join(cwd, 'scripts'));
  store.pushState('script.existing', 'off');
  await writeFile(
    join(cwd, 'scripts/remind.yaml'),
    'sequence: [{condition: state, entity_id: script.existing, state: "off"}]'
  );
  await writeFile(
    join(cwd, 'scripts/caller.yaml'),
    'sequence: [{action: script.remind}, {condition: state, entity_id: script.visitors, state: "off"}]'
  );
  assert.partialDeepStrictEqual((await run(['check', '--workspace', '--references'])).json(), {
    valid: true,
    issues: [],
    deferred: [{ id: 'caller', reason: 'entity_registration', target: { id: 'script.visitors' } }]
  });
  assert.partialDeepStrictEqual((await run(['sync', 'push', '--dry-run'])).json(), [
    { id: 'remind', issues: [] },
    { id: 'caller', issues: [], deferred: [{ reason: 'entity_registration' }] }
  ]);
  ha.onCommand = (cmd) => {
    if (cmd === 'get_states' && store.configs.has('script:remind'))
      store.pushState('script.visitors', 'off');
  };
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(store.configs.has('script:caller'));
});

test('unresolved script peers cannot justify each other by filename order', async () => {
  const { run, cwd } = await setup();
  await mkdir(join(cwd, 'scripts'));
  await Promise.all(
    ['first', 'second'].map((name, index) =>
      writeFile(
        join(cwd, `scripts/${name}.yaml`),
        `sequence: [{condition: state, entity_id: script.${index ? 'first' : 'second'}, state: "on"}]`
      )
    )
  );
  const result = JSON.parse((await run(['check', '--workspace', '--references'])).stdout);
  assert.deepEqual(result.deferred, []);
  assert.deepEqual(
    result.issues.map((row: { target: { id: string } }) => row.target.id),
    ['script.second', 'script.first']
  );
});

test('a renamed helper provides only its actual entity and loses it on removal', async () => {
  const { run, cwd, store } = await setup();
  const id = 'input_boolean.guest',
    runtime = 'input_boolean.visitors';
  store.helpers.set(id, {
    domain: 'input_boolean',
    id: 'guest',
    settings: { id: 'guest', name: 'Guest' }
  });
  store.entities.push({
    entity_id: runtime,
    platform: 'input_boolean',
    unique_id: 'guest',
    id: 'e10',
    labels: [],
    aliases: []
  });
  assert.equal((await run(['sync', 'pull', 'helper', id])).exitCode, 0);
  await mkdir(join(cwd, 'scripts'));
  await writeFile(
    join(cwd, 'scripts/test.yaml'),
    `sequence: [{action: light.turn_on, target: {entity_id: [${id}, ${runtime}]}}]`
  );
  const check = async () =>
    JSON.parse((await run(['check', '--workspace', '--references'])).stdout).issues.map(
      (i: { target: { id: string } }) => i.target.id
    );
  assert.deepEqual(await check(), [id]);
  await rm(join(cwd, `helpers/${id}.yaml`));
  assert.deepEqual(await check(), [id, runtime]);
  await writeFile(join(cwd, 'helpers/input_boolean.replacement.yaml'), '[]');
  assert.partialDeepStrictEqual((await run(['check', '--workspace', '--references'])).json(), {
    issues: [{ code: 'config_error' }, { code: 'not_found', target: { id: runtime } }],
    deferred: [{ reason: 'invalid_provider', target: { id } }]
  });
  await writeFile(join(cwd, 'helpers/input_boolean.replacement.yaml'), 'name: Replacement');
  assert.deepEqual(await check(), [runtime]);
  assert.equal((await run(['sync', 'push'])).exitCode, 1);
  assert.ok(store.helpers.has(id));
  assert.equal(store.helpers.has('input_boolean.replacement'), false);
});

test('script services belong to the selected plan, not every script on disk', async () => {
  const { run, cwd } = await setup();
  await mkdir(join(cwd, 'scripts'));
  await mkdir(join(cwd, 'automations'));
  await writeFile(join(cwd, 'scripts/remind.yaml'), 'sequence: []');
  await writeFile(
    join(cwd, 'automations/go.yaml'),
    'triggers: []\nactions: [{action: script.remind}]'
  );
  assert.match(
    (await run(['sync', 'push', 'automation', 'go'])).stderr,
    /not_found: service "script.remind"/
  );
  const args = ['check', '--workspace', '--references'];
  assert.equal(JSON.parse((await run(args)).stdout).valid, true);
  await writeFile(join(cwd, 'scripts/remind.yaml'), 'alias: Invalid');
  assert.partialDeepStrictEqual((await run(args)).json(), {
    valid: false,
    deferred: [{ reason: 'invalid_provider', target: { kind: 'service', id: 'script.remind' } }]
  });
});

test('push fails when a file still references a helper it deletes', async () => {
  const form = saveAsHa('automation', 'guest', {
    alias: 'Guest',
    trigger: [{ platform: 'state', entity_id: 'input_boolean.guest_mode' }],
    action: []
  });
  const configs = new Map<string, unknown>([['automation:guest', form]]);
  const { run, cwd, store } = await setup(configs);
  store.helpers.set('input_boolean.guest_mode', {
    id: 'guest_mode',
    domain: 'input_boolean',
    settings: { id: 'guest_mode', name: 'Guest mode' }
  });
  store.entities.push({
    entity_id: 'input_boolean.guest_mode',
    platform: 'input_boolean',
    unique_id: 'guest_mode',
    id: 'e8',
    labels: [],
    aliases: []
  });
  await mkdir(join(cwd, 'automations'), { recursive: true });
  await writeFile(
    join(cwd, 'automations', 'guest.yaml'),
    'alias: Guest\ntrigger:\n  - platform: state\n    entity_id: input_boolean.guest_mode\naction: []\n'
  );
  await writeLock(cwd, { automation: { guest: configHash(form) } });
  await run(['sync', 'pull', 'helper', 'input_boolean.guest_mode']);
  await rm(join(cwd, 'helpers', 'input_boolean.guest_mode.yaml'));
  assert.partialDeepStrictEqual((await run(['check', '--workspace', '--references'])).json(), {
    checked: 2,
    valid: false,
    issues: [{ file: 'automations/guest.yaml', target: { id: 'input_boolean.guest_mode' } }]
  });
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(
    result.stderr,
    /^not_found: entity "input_boolean\.guest_mode" referenced at trigger\[0\]\.entity_id/
  );
  assert.equal(store.helpers.has('input_boolean.guest_mode'), true);
  assert.equal(
    store.events.filter((event) => /\/(delete|remove|update|create)$/.test(event)).length,
    0
  );
});

// --- IDs Home Assistant assigns ---

test('push stops with ha_error when HA creates an area under another id', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'floors'), { recursive: true });
  await writeFile(join(cwd, 'floors', 'loft.yaml'), 'name: Loft\n');
  await mkdir(join(cwd, 'areas'), { recursive: true });
  await writeFile(join(cwd, 'areas', 'guest.yaml'), 'name: Guest Room\n');
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(
    result.stderr,
    /ha_error: sync push failed at area "guest" after 1 completed operation\(s\): area "guest" was created as "guest_room"/
  );
  assert.match(result.stderr, /Rename "areas\/guest\.yaml"/);
  assert.equal(
    store.areas.some((a) => a['area_id'] === 'guest_room'),
    true
  );
  const lock = await readLock(cwd);
  assert.deepEqual(lockedIds(lock, 'floor'), ['loft']);
  assert.equal(lock['area'], undefined);
  // Renaming the file to the assigned id takes the item over as a no-op.
  await rm(join(cwd, 'areas', 'guest.yaml'));
  await writeFile(join(cwd, 'areas', 'guest_room.yaml'), 'name: Guest Room\n');
  const retry = await run(['sync', 'push']);
  assert.equal(retry.exitCode, 0, retry.stderr);
  assert.deepEqual(retry.json(), [
    {
      kind: 'area',
      id: 'guest_room',
      operation: 'lock',
      local: 'added',
      remote: 'added',
      same: true
    }
  ]);
  assert.deepEqual(lockedIds(await readLock(cwd), 'area'), ['guest_room']);
});

// --- entity lookup by registry id ---

test('a lock registry id from another instance falls back to the entity id and is re-recorded', async () => {
  const { run, cwd } = await setup();
  await run(['sync', 'pull', 'entity', 'sensor.hall_temp']);
  const lock = await readLock(cwd);
  const entry = lock['entity']?.['sensor.hall_temp'];
  await writeLock(cwd, {
    entity: { 'sensor.hall_temp': { hash: String(entry?.['hash']), id: 'registry-id-elsewhere' } }
  });
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [{ kind: 'entity', id: 'sensor.hall_temp', operation: 'lock' }]);
  assert.equal((await readLock(cwd))['entity']?.['sensor.hall_temp']?.['id'], 'e2');
});

test('pull refreshes an entity re-registered under a new registry id', async () => {
  const { run, cwd, store } = await setup();
  await run(['sync', 'pull', 'entity', 'sensor.hall_temp']);
  const entry = store.entities.find((e) => e['entity_id'] === 'sensor.hall_temp')!;
  entry['id'] = 'e99';
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [{ kind: 'entity', id: 'sensor.hall_temp', operation: 'lock' }]);
  assert.equal((await readLock(cwd))['entity']?.['sensor.hall_temp']?.['id'], 'e99');
});

// --- push sends local changes ---

const script = (id: string, alias: string) => saveAsHa('script', id, { alias, sequence: [] });
const scriptRow = (id: string, rest: object) => ({ kind: 'script', id, ...rest });

/** Tracked scripts `mine`, `theirs` and `gone`, changed here, in HA and deleted in HA. */
async function drifted() {
  const env = await setup(
    new Map(['mine', 'theirs', 'gone'].map((id) => [`script:${id}`, script(id, 'Old')]))
  );
  const pulled = await env.run(['sync', 'pull', 'script', 'mine', 'theirs', 'gone']);
  assert.equal(pulled.exitCode, 0, pulled.stderr);
  const edit = (id: string, alias: string) =>
    writeFile(join(env.cwd, `scripts/${id}.yaml`), `alias: ${alias}\nsequence: []\n`);
  await edit('mine', 'Mine');
  env.store.configs.set('script:theirs', script('theirs', 'Theirs'));
  env.store.configs.delete('script:gone');
  const alias = (id: string) => env.store.configs.get(`script:${id}`)?.['alias'];
  return { ...env, edit, alias };
}

test('push sends local changes past items that changed only in HA, and pull then fetches those', async () => {
  const { run, cwd, alias } = await drifted();
  const base = (await readLock(cwd))['script'];
  const expected = [
    scriptRow('gone', { operation: 'skip', remote: 'deleted' }),
    scriptRow('mine', { operation: 'update', local: 'modified' }),
    scriptRow('theirs', { operation: 'skip', remote: 'modified' })
  ];
  const preview = (await run(['sync', 'push', '--dry-run'])).json();
  assert.partialDeepStrictEqual(preview, expected);
  assert.deepEqual((await run(['sync', 'push'])).json(), expected);
  assert.deepEqual(['mine', 'theirs', 'gone'].map(alias), ['Mine', 'Theirs', undefined]);
  const lock = (await readLock(cwd))['script'];
  assert.deepEqual([lock?.['theirs'], lock?.['gone']], [base?.['theirs'], base?.['gone']]);
  assert.deepEqual((await run(['sync', 'pull'])).json(), [
    scriptRow('gone', { operation: 'delete', remote: 'deleted' }),
    scriptRow('theirs', { operation: 'update', remote: 'modified' })
  ]);
  assert.deepEqual((await run(['sync', 'status'])).json(), []);
});

test('push --force makes HA match files whose item changed only in HA', async () => {
  const { run, alias } = await drifted();
  const expected = [
    scriptRow('gone', { operation: 'create', remote: 'deleted' }),
    scriptRow('mine', { operation: 'update', local: 'modified' }),
    scriptRow('theirs', { operation: 'update', remote: 'modified' })
  ];
  const preview = await run(['sync', 'push', '--force', '--dry-run']);
  assert.partialDeepStrictEqual(preview.json(), expected);
  assert.doesNotMatch(preview.stdout, /conflict/);
  assert.deepEqual((await run(['sync', 'push', '--force'])).json(), expected);
  assert.deepEqual(['mine', 'theirs', 'gone'].map(alias), ['Mine', 'Old', 'Old']);
  assert.deepEqual((await run(['sync', 'status'])).json(), []);
});

test('one item changed on both sides blocks the whole push', async () => {
  const { run, edit, alias } = await drifted();
  await edit('theirs', 'Both');
  const result = await run(['sync', 'push']);
  assert.match(
    result.stderr,
    /^conflict: push blocked: script "theirs" \(modified here, modified in Home Assistant\)\n/
  );
  assert.equal(result.stdout, '');
  assert.equal(alias('mine'), 'Old');
  const check = (await run(['check', '--workspace'])).json();
  assert.partialDeepStrictEqual(check, {
    valid: false,
    issues: [{ id: 'theirs', code: 'conflict' }]
  });
});

test('check accepts items that changed only in HA', async () => {
  const { run } = await drifted();
  assert.partialDeepStrictEqual((await run(['check', '--workspace'])).json(), {
    valid: true,
    checked: 3,
    issues: []
  });
});

test('push skips an unedited file of an entity renamed in HA, also with --force', async () => {
  const { run, cwd } = await renamedLamp();
  const before = await readLock(cwd);
  for (const flags of [[], ['--force']])
    // eslint-disable-next-line no-await-in-loop -- Both runs share one workspace.
    assert.deepEqual((await run(['sync', 'push', ...flags])).json(), [
      {
        kind: 'entity',
        id: 'light.lamp',
        operation: 'skip',
        remote: 'renamed',
        newId: 'light.reading_lamp'
      }
    ]);
  assert.deepEqual(await readLock(cwd), before);
});

test('an item that moved to YAML counts as changed in HA and does not block others', async () => {
  const { run, store, edit, alias } = await drifted();
  const id = 'input_boolean.guest';
  store.helpers.set(id, {
    domain: 'input_boolean',
    id: 'guest',
    settings: { id: 'guest', name: 'Guest' }
  });
  await run(['sync', 'pull', 'helper', id]);
  store.helpers.delete(id);
  store.pushState(id, 'off');
  store.entities.push({
    entity_id: id,
    id: 'e-guest',
    platform: 'input_boolean',
    unique_id: 'guest',
    labels: [],
    aliases: []
  });
  await edit('theirs', 'Theirs');
  const moved = { kind: 'helper', id, remote: 'modified' };
  assert.deepEqual((await run(['sync', 'status', 'helper'])).json(), [moved]);
  const pushed = (await run(['sync', 'push'])).json();
  assert.partialDeepStrictEqual(pushed, [{ ...moved, operation: 'skip' }]);
  assert.equal(alias('mine'), 'Mine');
  assert.match((await run(['sync', 'push', '--force'])).stderr, /^conflict: .*defined in YAML/);
});

test('push keeps what an item edited in HA still uses, but not its other missing references', async () => {
  const { run, cwd, store } = await setup();
  const helper = 'input_boolean.guest';
  store.helpers.set(helper, {
    domain: 'input_boolean',
    id: 'guest',
    settings: { id: 'guest', name: 'Guest' }
  });
  store.pushState(helper, 'off');
  store.entities.push({
    entity_id: helper,
    id: 'e-guest',
    platform: 'input_boolean',
    unique_id: 'guest',
    labels: [],
    aliases: []
  });
  store.configs.set('script:user', script('user', 'Old'));
  await run(['sync', 'pull', 'helper', helper]);
  await run(['sync', 'pull', 'script', 'user']);
  const using = (...ids: string[]) =>
    saveAsHa('script', 'user', {
      alias: 'New',
      sequence: [{ action: 'light.turn_on', target: { entity_id: ids } }]
    });
  store.configs.set('script:user', using(helper, 'light.nonexistent'));
  await rm(join(cwd, `helpers/${helper}.yaml`));
  const preview = await run(['sync', 'push', '--dry-run']);
  assert.partialDeepStrictEqual(preview.json(), [
    scriptRow('user', {
      operation: 'skip',
      remote: 'modified',
      issues: [{ target: { kind: 'entity', id: helper } }]
    }),
    { id: helper, operation: 'delete' }
  ]);
  assert.match((await run(['sync', 'push'])).stderr, /^not_found: entity "input_boolean\.guest"/);
  assert.ok(store.helpers.has(helper));
  store.configs.set('script:user', using('light.nonexistent'));
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(!store.helpers.has(helper));
});

test('a deleted file stays deleted on a pull of everything until it is named or forced', async () => {
  const { run, cwd, store } = await setup(scripts('a', 'b'));
  await run(['sync', 'pull', 'script', 'a', 'b']);
  const lock = await readLock(cwd);
  await rm(join(cwd, 'scripts/a.yaml'));
  const skipped = [scriptRow('a', { operation: 'skip', local: 'deleted' })];
  assert.deepEqual((await run(['sync', 'pull'])).json(), skipped);
  assert.deepEqual(await readdir(join(cwd, 'scripts')), ['b.yaml']);
  assert.deepEqual(await readLock(cwd), lock);
  const restored = [scriptRow('a', { operation: 'create', local: 'deleted' })];
  assert.deepEqual((await run(['sync', 'pull', '--force', '--dry-run'])).json(), restored);
  assert.deepEqual((await run(['sync', 'pull', 'script', 'a'])).json(), restored);
  assert.deepEqual(await readdir(join(cwd, 'scripts')), ['a.yaml', 'b.yaml']);
  assert.ok(store.configs.has('script:a'));
});

test('status, pull and push take several IDs or a kind, without looking at other items', async () => {
  const { run, cwd, edit, store } = await drifted();
  store.helpers.set('input_boolean.guest', {
    domain: 'input_boolean',
    id: 'guest',
    settings: { id: 'guest', name: 'Guest' }
  });
  await run(['sync', 'pull', 'helper', 'input_boolean.guest']);
  const ids = (result: { json: () => unknown }) =>
    (result.json() as { id: string }[]).map(({ id }) => id);
  assert.deepEqual(ids(await run(['sync', 'status', 'script', 'theirs', 'mine', 'mine'])), [
    'mine',
    'theirs'
  ]);
  assert.match(
    (await run(['sync', 'status', 'script', 'mine', 'nope'])).stderr,
    /^not_found.*nope/
  );
  await edit('gone', 'Again');
  await writeFile(join(cwd, 'helpers/input_boolean.guest.yaml'), '[broken');
  await writeFile(join(cwd, 'helpers/notes.txt'), 'not an item');
  const conflict = await run(['sync', 'push', 'script', 'mine', 'gone']);
  assert.match(conflict.stderr, /^conflict: .*"gone" \(modified here, deleted in Home Assistant\)/);
  assert.deepEqual(ids(await run(['sync', 'push', 'script', 'mine', 'theirs', 'mine'])), [
    'mine',
    'theirs'
  ]);
  assert.deepEqual((await run(['sync', 'pull', 'script'])).json(), [
    scriptRow('gone', { operation: 'skip', local: 'modified', remote: 'deleted' }),
    scriptRow('theirs', { operation: 'update', remote: 'modified' })
  ]);
  assert.deepEqual(ids(await run(['sync', 'status', 'script'])), ['gone']);
  const none = await run(['sync', 'pull', 'scene']);
  assert.match(none.stderr, /^not_found: No tracked scene.*\nhint: .*hactl sync pull scene <id>/);
});

// --- pull follows entity renames ---

async function renamedLamp() {
  const { run, cwd, store } = await setup();
  store.entities.push({
    entity_id: 'light.lamp',
    platform: 'hue',
    unique_id: 'lamp-1',
    id: 'e9',
    labels: [],
    aliases: []
  });
  const pulled = await run(['sync', 'pull', 'entity', 'light.lamp']);
  assert.equal(pulled.exitCode, 0, pulled.stderr);
  const record = store.entities.find((e) => e['id'] === 'e9')!;
  record['entity_id'] = 'light.reading_lamp';
  return { run, cwd, store };
}

test('status without SSH compares other kinds and lists the ones it could not check', async () => {
  const { run, ssh } = await baseSetup();
  const cwd = await tempDir();
  const status = (...args: string[]) => run(['sync', 'status', ...args], undefined, { cwd });
  await mkdir(join(cwd, 'scripts'));
  await writeFile(join(cwd, 'scripts/new.yaml'), 'alias: New\nsequence: []\n');
  await mkdir(join(cwd, 'packages'));
  await writeFile(join(cwd, 'packages/heating.yaml'), 'input_boolean: {}\n');
  const result = await status();
  assert.equal(result.stderr, '');
  assert.deepEqual(
    (result.json() as { kind: string }[]).toSorted((a, b) => a.kind.localeCompare(b.kind)),
    [
      {
        kind: 'package',
        id: 'heating',
        local: 'added',
        remote: 'unknown',
        reason: 'ssh_not_configured'
      },
      { kind: 'script', id: 'new', local: 'added' }
    ]
  );
  const selected = await status('package');
  assert.match(selected.stderr, /^ssh_not_configured/);
  assert.equal(selected.stdout, '');
  assert.deepEqual(ssh.calls, []);
});

test('unmanaged status discovers stored items without adopting them or touching SSH', async () => {
  const { run, store, ha, cwd, ssh } = await setup();
  store.pushState('automation.runtime', 'on', { id: 'stored' });
  store.pushState('automation.yaml', 'on', { id: 'manual' });
  store.configs.set('automation:stored', automationConfig);
  ha.failures['energy/get_prefs'] = { code: 'not_found', message: 'No prefs' };
  const args = ['sync', 'status', '--unmanaged'];
  const result = await run(args);
  assert.equal(result.stderr, '');
  assert.deepEqual(
    JSON.parse(result.stdout).filter((row: { kind: string }) => row.kind === 'automation'),
    [{ kind: 'automation', id: 'stored', remote: 'added' }]
  );
  assert.deepEqual(await readdir(cwd), []);
  assert.deepEqual(ssh.calls, []);
  await mkdir(join(cwd, 'automations'));
  await writeFile(join(cwd, 'automations/stored.yaml'), 'alias: Different');
  assert.deepEqual((await run([...args, 'automation'])).json(), []);
  assert.equal((await run(['sync', 'pull'])).exitCode, 1);
  ha.failures['config/area_registry/list'] = { code: 'unauthorized', message: 'denied' };
  const denied = await run(args);
  assert.equal(denied.stdout, '');
  assert.notEqual(denied.exitCode, 0);
});

test('unmanaged status needs explicit SSH selection and readable entity records', async () => {
  const { ha, run } = await baseSetup();
  const args = ['sync', 'status', '--unmanaged'];
  assert.match((await run([...args, 'package'])).stderr, /^ssh_not_configured/);
  ha.failures['config/entity_registry/get_entries'] = { code: 'unauthorized', message: 'denied' };
  const result = await run([...args, 'entity']);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
});

test('unmanaged status names what a user set on entities and devices, and --all adds the rest', async () => {
  const { run, store, ha } = await setup();
  const entity = (id: string) => store.entities.find((e) => e['entity_id'] === id)!;
  Object.assign(entity('switch.hidden_plug'), { disabled_by: 'user', hidden_by: 'integration' });
  // A null alias stands for the entity's own name, not for one a user added.
  entity('light.kitchen')['aliases'] = [null];
  entity('automation.hall_light')['aliases'] = [null, 'Hall'];
  const list = async (...args: string[]) =>
    (await run(['sync', 'status', ...args, '--unmanaged'])).json() as { id: string }[];
  const entities = [
    { kind: 'entity', id: 'automation.hall_light', remote: 'added', fields: ['aliases'] },
    { kind: 'entity', id: 'light.kitchen', remote: 'added', fields: ['labels'] },
    { kind: 'entity', id: 'sensor.hall_temp', remote: 'added', fields: ['name', 'area'] },
    { kind: 'entity', id: 'switch.hidden_plug', remote: 'added', fields: ['disabled'] }
  ];
  assert.deepEqual(await list('entity'), entities);
  // Aliases of all entities come in one request.
  assert.equal(ha.sent.filter((m) => String(m['type']).includes('registry/get')).length, 1);
  assert.deepEqual(await list('device'), [
    { kind: 'device', id: 'dev-kitchen', remote: 'added', fields: ['area'] },
    { kind: 'device', id: 'dev-plug', remote: 'added', fields: ['name'] }
  ]);
  const everything = await list('entity', '--all');
  assert.deepEqual(
    everything.filter(({ id }) => !entities.some((row) => row.id === id)),
    ['script.notify_all', 'sensor.unused'].map((id) => ({
      kind: 'entity',
      id,
      remote: 'added',
      fields: []
    }))
  );
  assert.ok((await list('area')).every((row) => !('fields' in row)));
});

test('unmanaged inventory excludes a tracked rename and leaves its lock intact', async () => {
  const { cwd, run } = await renamedLamp();
  const before = await readFile(lockPath(cwd));
  const result = await run(['sync', 'status', 'entity', '--unmanaged', '--all']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /reading_lamp/);
  assert.deepEqual(await readFile(lockPath(cwd)), before);
});

test('unmanaged status rejects invalid scope and missing workspace offline', async () => {
  const { run, cwd, ha } = await setup();
  const args = ['sync', 'status', '--unmanaged'];
  assert.equal((await run([...args, 'entity', 'light.lamp'])).exitCode, 252);
  await writeFile(join(cwd, '.hactl.json'), '{"workspace":"absent"}');
  assert.match((await run(args)).stderr, /^config_error/);
  assert.deepEqual(ha.urls, []);
});

test('pull moves the file and lock entry of an entity renamed in HA', async () => {
  const { run, cwd } = await renamedLamp();
  assert.deepEqual((await run(['sync', 'pull', '--dry-run'])).json(), [
    {
      kind: 'entity',
      id: 'light.lamp',
      operation: 'rename',
      remote: 'renamed',
      newId: 'light.reading_lamp'
    }
  ]);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    {
      kind: 'entity',
      id: 'light.lamp',
      operation: 'rename',
      remote: 'renamed',
      newId: 'light.reading_lamp'
    }
  ]);
  await assert.rejects(readFile(join(cwd, 'entities', 'light.lamp.yaml'), 'utf8'), {
    code: 'ENOENT'
  });
  assert.ok(await readFile(join(cwd, 'entities', 'light.reading_lamp.yaml'), 'utf8'));
  const lock = await readLock(cwd);
  assert.equal(lock['entity']?.['light.lamp'], undefined);
  assert.equal(lock['entity']?.['light.reading_lamp']?.['id'], 'e9');
});

test('a targeted pull of a renamed entity reports the old and new id', async () => {
  const { run, cwd } = await renamedLamp();
  const result = await run(['sync', 'pull', 'entity', 'light.lamp']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    {
      kind: 'entity',
      id: 'light.lamp',
      operation: 'rename',
      remote: 'renamed',
      newId: 'light.reading_lamp'
    }
  ]);
  await assert.rejects(readFile(join(cwd, 'entities', 'light.lamp.yaml'), 'utf8'), {
    code: 'ENOENT'
  });
  assert.equal((await readLock(cwd))['entity']?.['light.reading_lamp']?.['id'], 'e9');
});

test('pull skips a renamed entity whose file has local edits', async () => {
  const { run, cwd } = await renamedLamp();
  const file = join(cwd, 'entities', 'light.lamp.yaml');
  await writeFile(file, 'name: My lamp\n');
  const lockBefore = await readFile(lockPath(cwd), 'utf8');
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    {
      kind: 'entity',
      id: 'light.lamp',
      operation: 'skip',
      local: 'modified',
      remote: 'renamed',
      newId: 'light.reading_lamp'
    }
  ]);
  assert.equal(await readFile(file, 'utf8'), 'name: My lamp\n');
  assert.equal(await readFile(lockPath(cwd), 'utf8'), lockBefore);
});

test('pull skips a renamed entity whose new id already has a file', async () => {
  const { run, cwd } = await renamedLamp();
  await writeFile(join(cwd, 'entities', 'light.reading_lamp.yaml'), 'name: Other\n');
  const blocked = await run(['sync', 'pull', 'entity', 'light.lamp', '--force']);
  assert.equal(blocked.exitCode, 1);
  assert.match(blocked.stderr, /^conflict: .*\nhint: .*destination file.*lock entry/);
  assert.doesNotMatch(blocked.stderr, /--force/);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    {
      kind: 'entity',
      id: 'light.lamp',
      operation: 'skip',
      remote: 'renamed',
      newId: 'light.reading_lamp',
      occupied: true
    }
  ]);
  assert.equal(
    await readFile(join(cwd, 'entities', 'light.reading_lamp.yaml'), 'utf8'),
    'name: Other\n'
  );
});

test('a targeted pull of a renamed entity with local edits fails conflict', async () => {
  const { run, cwd } = await renamedLamp();
  await writeFile(join(cwd, 'entities', 'light.lamp.yaml'), 'name: My lamp\n');
  const result = await run(['sync', 'pull', 'entity', 'light.lamp']);
  assert.equal(result.exitCode, 1);
  assert.match(
    result.stderr,
    /^conflict: entity "light\.lamp" was renamed to "light\.reading_lamp"/
  );
});

test('push refuses, even with --force, an entity renamed in HA', async () => {
  const { run, cwd, store } = await renamedLamp();
  await writeFile(join(cwd, 'entities', 'light.lamp.yaml'), 'name: My lamp\n');
  assert.match(
    (await run(['sync', 'push', 'entity', 'light.lamp', '--force'])).stderr,
    /^conflict: .*renamed/
  );
  const result = await run(['sync', 'push', '--force']);
  assert.equal(result.exitCode, 1);
  assert.match(
    result.stderr,
    /^conflict: entity "light\.lamp" was renamed to "light\.reading_lamp" in Home Assistant/
  );
  assert.match(result.stderr, /hactl sync pull/);
  assert.equal(store.events.filter((event) => /registry\/(update|remove)/.test(event)).length, 0);
  // The lock still maps the old id.
  assert.equal((await readLock(cwd))['entity']?.['light.lamp']?.['id'], 'e9');
});

// --- entities and devices are never created or deleted ---

test('push creates a helper, then writes the entity file it registered', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'helpers'), { recursive: true });
  await writeFile(join(cwd, 'helpers', 'input_boolean.guest_mode.yaml'), 'name: Guest mode\n');
  await mkdir(join(cwd, 'entities'), { recursive: true });
  await writeFile(join(cwd, 'entities', 'input_boolean.guest_mode.yaml'), 'aliases:\n  - night\n');
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    { kind: 'helper', id: 'input_boolean.guest_mode', operation: 'create', local: 'added' },
    { kind: 'entity', id: 'input_boolean.guest_mode', operation: 'update', local: 'added' }
  ]);
  const entity = store.entities.find((e) => e['entity_id'] === 'input_boolean.guest_mode');
  assert.deepEqual(entity?.['aliases'], ['night']);
  const lock = await readLock(cwd);
  assert.equal(typeof lock['entity']?.['input_boolean.guest_mode']?.['id'], 'string');
});

test('push --dry-run marks a waiting entity file with pending: true', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'helpers'), { recursive: true });
  await writeFile(join(cwd, 'helpers', 'input_boolean.guest_mode.yaml'), 'name: Guest mode\n');
  await mkdir(join(cwd, 'entities'), { recursive: true });
  await writeFile(join(cwd, 'entities', 'input_boolean.guest_mode.yaml'), 'aliases:\n  - night\n');
  const result = await run(['sync', 'push', '--dry-run']);
  assert.equal(result.exitCode, 0, result.stderr);
  const preview = result.json() as Record<string, unknown>[];
  const entity = preview.find((entry) => entry['kind'] === 'entity');
  assert.equal(entity?.['operation'], 'update');
  assert.equal(entity?.['pending'], true);
  const helper = preview.find((entry) => entry['kind'] === 'helper');
  assert.equal(helper?.['operation'], 'create');
  assert.equal(store.helpers.size, 0);
  assert.equal(store.events.filter((event) => /\/(create|update)$/.test(event)).length, 0);
});

test('a pending entity that never appears fails after the creates it waited for', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'helpers'), { recursive: true });
  await writeFile(join(cwd, 'helpers', 'input_boolean.guest_mode.yaml'), 'name: Guest mode\n');
  await mkdir(join(cwd, 'entities'), { recursive: true });
  await writeFile(join(cwd, 'entities', 'input_boolean.guest.yaml'), 'aliases:\n  - night\n');
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(
    result.stderr,
    /not_found: sync push failed at entity "input_boolean\.guest" after 1 completed operation\(s\)/
  );
  assert.equal(store.helpers.has('input_boolean.guest_mode'), true);
  assert.deepEqual(lockedIds(await readLock(cwd), 'helper'), ['input_boolean.guest_mode']);
});

test('an entity file for an unknown entity fails not_found when nothing creates it', async () => {
  const { run, cwd, store } = await setup();
  await mkdir(join(cwd, 'entities'), { recursive: true });
  await writeFile(join(cwd, 'entities', 'light.nonexistent.yaml'), 'aliases: []\n');
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^not_found: entity "light\.nonexistent" does not exist/);
  assert.equal(
    store.events.filter((event) => /\/(create|update|delete|remove)$/.test(event)).length,
    0
  );
});

test('a locked entity HA no longer has is skipped, and --force cannot bring it back', async () => {
  const { run, store } = await setup();
  await run(['sync', 'pull', 'entity', 'sensor.hall_temp']);
  const index = store.entities.findIndex((e) => e['entity_id'] === 'sensor.hall_temp');
  store.entities.splice(index, 1);
  const result = await run(['sync', 'push']);
  assert.deepEqual(result.json(), [
    { kind: 'entity', id: 'sensor.hall_temp', operation: 'skip', remote: 'deleted' }
  ]);
  const forced = await run(['sync', 'push', '--force']);
  assert.match(
    forced.stderr,
    /^conflict: entity "sensor\.hall_temp" no longer exists in Home Assistant/
  );
  assert.equal(store.events.filter((event) => /registry\/(update|remove)/.test(event)).length, 0);
});

test('a locked entity without a file fails push with config_error', async () => {
  const { run, cwd, store } = await setup();
  await run(['sync', 'pull', 'entity', 'sensor.hall_temp']);
  await rm(join(cwd, 'entities', 'sensor.hall_temp.yaml'));
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^config_error: entity "sensor\.hall_temp" is locked/);
  assert.match(result.stderr, /remove "sensor\.hall_temp" from the entity lock/);
  assert.equal(store.events.filter((event) => /registry\/(update|remove)/.test(event)).length, 0);
});

test('a locked device gone on both sides only drops its lock entry', async () => {
  const { run, cwd, store } = await setup();
  await writeLock(cwd, { device: { 'dev-gone': someHash } });
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    {
      kind: 'device',
      id: 'dev-gone',
      operation: 'lock',
      local: 'deleted',
      remote: 'deleted',
      same: true
    }
  ]);
  assert.deepEqual(await readLock(cwd), {});
  assert.equal(
    store.events.filter((event) => /registry\/(update|delete|remove)/.test(event)).length,
    0
  );
});

// --- file headers ---

const lampDevice = {
  id: 'dev-lamp',
  name: 'Desk lamp',
  manufacturer: 'Acme',
  model: 'X1 Lamp',
  identifiers: [['zha', 'abc']],
  labels: []
};
const lampHeader = '# hactl: Acme X1 Lamp, Desk lamp (zha)';

test('sync pull device writes the header line and locks the header-less form', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ ...lampDevice });
  const result = await run(['sync', 'pull', 'device', 'dev-lamp']);
  assert.equal(result.exitCode, 0, result.stderr);
  const file = await readFile(join(cwd, 'devices', 'dev-lamp.yaml'), 'utf8');
  assert.ok(file.startsWith(`${lampHeader}\n`), file);
  assert.deepEqual(await readLock(cwd), {
    device: { 'dev-lamp': { hash: configHash({ labels: [] }) } }
  });
});

test('a kind without a header gets no hactl line', async () => {
  const configs = new Map<string, unknown>([
    ['automation:evening', saveAsHa('automation', 'evening', automationConfig)]
  ]);
  const { run, cwd } = await setup(configs);
  const result = await run(['sync', 'pull', 'automation', 'evening']);
  assert.equal(result.exitCode, 0, result.stderr);
  const file = await readFile(join(cwd, 'automations', 'evening.yaml'), 'utf8');
  assert.doesNotMatch(file, /# hactl:/);
});

test('a header text with a line break is written as one line', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ id: 'dev-nl', name: 'Desk\nlamp', labels: [] });
  const result = await run(['sync', 'pull', 'device', 'dev-nl']);
  assert.equal(result.exitCode, 0, result.stderr);
  const file = await readFile(join(cwd, 'devices', 'dev-nl.yaml'), 'utf8');
  assert.ok(file.startsWith('# hactl: Desk lamp\n'), file);
  assert.equal(file.split('\n').filter((line) => line.startsWith('#')).length, 1);
});

test('push ignores a hand-edited header line', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ ...lampDevice });
  await run(['sync', 'pull', 'device', 'dev-lamp']);
  const file = join(cwd, 'devices', 'dev-lamp.yaml');
  const pulled = await readFile(file, 'utf8');
  await writeFile(file, `# hactl: hand-edited\n${pulled.slice(pulled.indexOf('\n') + 1)}`);
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), []);
});

test('the device header shows the HA name, not the user-set name', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ id: 'dev-lamp', name: 'Desk lamp', name_by_user: 'Reading light' });
  const result = await run(['sync', 'pull', 'device', 'dev-lamp']);
  assert.equal(result.exitCode, 0, result.stderr);
  const file = await readFile(join(cwd, 'devices', 'dev-lamp.yaml'), 'utf8');
  assert.ok(file.startsWith('# hactl: Desk lamp\n'), file);
  assert.match(file, /\nname: Reading light\n/);
});

test('a device with only a name gets a name-only header', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ id: 'dev-backup', name: 'Backup' });
  const result = await run(['sync', 'pull', 'device', 'dev-backup']);
  assert.equal(result.exitCode, 0, result.stderr);
  const file = await readFile(join(cwd, 'devices', 'dev-backup.yaml'), 'utf8');
  assert.ok(file.startsWith('# hactl: Backup\n'), file);
});

test('a device with nothing to describe gets no header line', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ id: 'dev-blank', name: null, manufacturer: null, model: null });
  const result = await run(['sync', 'pull', 'device', 'dev-blank']);
  assert.equal(result.exitCode, 0, result.stderr);
  const file = await readFile(join(cwd, 'devices', 'dev-blank.yaml'), 'utf8');
  assert.doesNotMatch(file, /# hactl:/);
});

test('pull removes a leftover header when the item has nothing to describe', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ id: 'dev-blank', name: null, manufacturer: null, model: null });
  await run(['sync', 'pull', 'device', 'dev-blank']);
  const file = join(cwd, 'devices', 'dev-blank.yaml');
  const body = await readFile(file, 'utf8');
  await writeFile(file, `# hactl: leftover\n${body}`);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await readFile(file, 'utf8'), body);
});

test('pull replaces a stale header and keeps every other byte', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ ...lampDevice });
  await run(['sync', 'pull', 'device', 'dev-lamp']);
  const file = join(cwd, 'devices', 'dev-lamp.yaml');
  const body = (await readFile(file, 'utf8')).split('\n').slice(1).join('\n');
  await writeFile(file, `# hactl: Acme X1 Lamp, Old name (zha)\n# my shelf spot\n${body}`);
  assert.deepEqual((await run(['sync', 'pull', '--dry-run'])).json(), [
    { kind: 'device', id: 'dev-lamp', operation: 'update' }
  ]);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [{ kind: 'device', id: 'dev-lamp', operation: 'update' }]);
  assert.equal(await readFile(file, 'utf8'), `${lampHeader}\n# my shelf spot\n${body}`);
});

test('pull inserts the header above a user comment first line', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ ...lampDevice });
  await run(['sync', 'pull', 'device', 'dev-lamp']);
  const file = join(cwd, 'devices', 'dev-lamp.yaml');
  const body = (await readFile(file, 'utf8')).split('\n').slice(1).join('\n');
  await writeFile(file, `# under the desk\n${body}`);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await readFile(file, 'utf8'), `${lampHeader}\n# under the desk\n${body}`);
});

test('a current header leaves a matching file byte-for-byte unchanged', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ ...lampDevice });
  await run(['sync', 'pull', 'device', 'dev-lamp']);
  const file = join(cwd, 'devices', 'dev-lamp.yaml');
  const before = await readFile(file, 'utf8');
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), []);
  assert.equal(await readFile(file, 'utf8'), before);
});

test('a locally edited file keeps its stale header and is skipped', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ ...lampDevice });
  await run(['sync', 'pull', 'device', 'dev-lamp']);
  const file = join(cwd, 'devices', 'dev-lamp.yaml');
  const edited = '# hactl: Acme X1 Lamp, Old name (zha)\nname: Elsewhere\nlabels: []\n';
  await writeFile(file, edited);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    { kind: 'device', id: 'dev-lamp', operation: 'skip', local: 'modified' }
  ]);
  assert.equal(await readFile(file, 'utf8'), edited);
});

test('a hactl line in a kind without a header stays untouched', async () => {
  const configs = new Map<string, unknown>([
    ['automation:evening', saveAsHa('automation', 'evening', automationConfig)]
  ]);
  const { run, cwd } = await setup(configs);
  await run(['sync', 'pull', 'automation', 'evening']);
  const file = join(cwd, 'automations', 'evening.yaml');
  const commented = `# hactl: notes\n${await readFile(file, 'utf8')}`;
  await writeFile(file, commented);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await readFile(file, 'utf8'), commented);
});

test('the header goes after a leading BOM', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ ...lampDevice });
  await run(['sync', 'pull', 'device', 'dev-lamp']);
  const file = join(cwd, 'devices', 'dev-lamp.yaml');
  const body = (await readFile(file, 'utf8')).split('\n').slice(1).join('\n');
  await writeFile(file, `\uFEFF${body}`);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await readFile(file, 'utf8'), `\uFEFF${lampHeader}\n${body}`);
});

test('a CRLF file keeps its line endings', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ ...lampDevice });
  await run(['sync', 'pull', 'device', 'dev-lamp']);
  const file = join(cwd, 'devices', 'dev-lamp.yaml');
  const body = (await readFile(file, 'utf8'))
    .split('\n')
    .slice(1)
    .join('\n')
    .replaceAll('\n', '\r\n');
  await writeFile(file, `# hactl: Acme X1 Lamp, Old name (zha)\r\n${body}`);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await readFile(file, 'utf8'), `${lampHeader}\r\n${body}`);
  await writeFile(file, body);
  await run(['sync', 'pull']);
  assert.equal(await readFile(file, 'utf8'), `${lampHeader}\r\n${body}`);
});

test('the header goes before a --- document marker', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ ...lampDevice });
  await run(['sync', 'pull', 'device', 'dev-lamp']);
  const file = join(cwd, 'devices', 'dev-lamp.yaml');
  const body = (await readFile(file, 'utf8')).split('\n').slice(1).join('\n');
  await writeFile(file, `---\n${body}`);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await readFile(file, 'utf8'), `${lampHeader}\n---\n${body}`);
});
