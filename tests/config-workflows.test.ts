import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  configDiff,
  configDiffByElement,
  configHash,
  referencesOf,
  sameConfig,
  writeBackup,
  type EditorBackup
} from '../src/config-store.ts';
import { Secret } from '../src/secret.ts';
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
const apiConfig = JSON.parse(
  await readFile(new URL('fixtures/api-config.json', import.meta.url), 'utf8')
);
const now = new Date('2026-01-01T09:00:00.000Z');

const automationConfig = {
  alias: 'Evening',
  trigger: [{ platform: 'state', entity_id: 'light.kitchen' }],
  action: [{ action: 'light.turn_on', target: { entity_id: 'light.kitchen' } }]
};

/** HA renames every step's `service` key to `action`, but never inside payload keys. */
function renameServiceAsHa(value: unknown): unknown {
  const skip = new Set(['data', 'data_template', 'target', 'variables', 'event_data', 'fields']);
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      return v.map(walk);
    }
    if (typeof v !== 'object' || v === null) {
      return v;
    }
    const input = v as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(input).map(([key, item]) => [
        key === 'service' && !Object.hasOwn(input, 'action') ? 'action' : key,
        skip.has(key) ? item : walk(item)
      ])
    );
  };
  return walk(value);
}

/** HA stores a posted automation or scene with an `id` and plural section keys; automation and script steps' `service` keys become `action`. */
function saveAsHa(kind: string, id: string, body: unknown): Record<string, unknown> {
  const raw = body as Record<string, unknown>;
  if (kind === 'scene') {
    return { id, ...raw };
  }
  const input = renameServiceAsHa(raw) as Record<string, unknown>;
  if (kind === 'script') {
    return input;
  }
  const stored: Record<string, unknown> = { id };
  const plural: Record<string, string> = {
    trigger: 'triggers',
    condition: 'conditions',
    action: 'actions'
  };
  for (const [key, value] of Object.entries(input)) {
    stored[plural[key] ?? key] = value;
  }
  return stored;
}

/** A FakeFetch answering /api/config/<kind>/config/<id> from a Map, normalizing like HA on POST. */
function configApi(configs: Map<string, unknown>): FakeFetch {
  const fetch = new FakeFetch();
  fetch.respond = ({ url, init }) => {
    const match = /\/api\/config\/(automation|script|scene)\/config\/(.+)$/.exec(url);
    if (match === null) {
      return jsonResponse({ message: 'not found' }, 404);
    }
    const [, kind = '', id = ''] = match;
    const key = `${kind}:${id}`;
    const method = init?.method ?? 'GET';
    if (method === 'POST') {
      configs.set(key, saveAsHa(kind, id, JSON.parse(String(init?.body))));
      return jsonResponse({ result: 'ok' });
    }
    if (method === 'DELETE') {
      configs.delete(key);
      return jsonResponse({ result: 'ok' });
    }
    return configs.has(key)
      ? jsonResponse(configs.get(key))
      : jsonResponse({ message: 'Resource not found' }, 404);
  };
  return fetch;
}

/** A home whose active context `home` has a token the fake HA and fake REST API accept. */
async function setup(configs = new Map<string, unknown>()) {
  const home = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, 'contexts.json'),
    JSON.stringify({
      contexts: [{ name: 'home', url: 'https://ha.example', install: { type: 'haos' } }]
    })
  );
  await writeFile(join(folder, 'config.json'), JSON.stringify({ context: 'home' }));
  const state = await tempDir();
  const keychain = new FakeKeychain();
  const ha = new FakeHa();
  keychain.tokens.set('home', ha.token);
  ha.results = { ...fixtures };
  const fetch = configApi(configs);
  const run = (args: readonly string[], stdin?: string) =>
    hactl(args, {
      home,
      keychain,
      ha,
      fetch,
      env: { XDG_STATE_HOME: state },
      now,
      ...(stdin === undefined ? {} : { stdin })
    });
  return { run, ha, fetch, home, state };
}

test('get automations lists entities sorted, with hash only for stored configs', async () => {
  const { run, ha, fetch } = await setup(new Map([['automation:a1', automationConfig]]));
  const states = [...(fixtures['get_states'] as unknown[])] as Record<string, unknown>[];
  states.push({
    entity_id: 'automation.evening',
    state: 'on',
    attributes: {
      friendly_name: 'Evening',
      id: 'a1',
      last_triggered: '2026-01-01T08:00:00.000000+00:00'
    },
    last_changed: 'x',
    last_reported: 'x',
    last_updated: 'x',
    context: { id: 'x', parent_id: null, user_id: null }
  });
  ha.results['get_states'] = states;
  const result = await run(['get', 'automations']);
  assert.equal(result.exitCode, 0, result.stderr);
  const list = result.json() as Record<string, unknown>[];
  assert.deepEqual(
    list.map((item) => item['entity']),
    ['automation.evening', 'automation.hall_light', 'automation.legacy']
  );
  const evening = list[0]!;
  assert.equal(evening['id'], 'a1');
  assert.equal(evening['name'], 'Evening');
  assert.equal(evening['state'], 'on');
  assert.equal(evening['lastTriggered'], '2026-01-01T08:00:00.000000+00:00');
  assert.equal(evening['hash'], configHash(automationConfig));
  // The fixture automations are not editor-managed (no `id` attribute), so no fetch for them.
  assert.equal(fetch.requests.length, 1);
  assert.ok(list[1]!['id'] === undefined && list[1]!['hash'] === undefined);
});

test('get automations --count and --limit bound the list', async () => {
  const { run } = await setup();
  const count = await run(['get', 'automations', '--count']);
  assert.deepEqual(count.json(), { count: 2 });
  const limited = await run(['get', 'automations', '--limit', '1']);
  const list = limited.json() as unknown[];
  assert.equal(list.length, 1);
  const rejected = await run(['get', 'automations', 'a1', '--count']);
  assert.equal(rejected.exitCode, -4);
  assert.match(rejected.stderr, /usage_error/);
});

test('get automations <id> prints the redacted config and its entity', async () => {
  const config = {
    id: 'a1',
    alias: 'Evening',
    triggers: [{ platform: 'state', entity_id: 'light.kitchen' }],
    actions: [
      { action: 'rest_command.notify', data: { url: 'https://hooks.example/x?token=abc123' } }
    ]
  };
  const { run, ha } = await setup(new Map([['automation:a1', config]]));
  const states = [...(fixtures['get_states'] as unknown[])] as Record<string, unknown>[];
  states.push({
    entity_id: 'automation.evening',
    state: 'on',
    attributes: {
      friendly_name: 'Evening',
      id: 'a1',
      last_triggered: '2026-01-01T08:00:00.000000+00:00'
    },
    last_changed: 'x',
    last_reported: 'x',
    last_updated: 'x',
    context: { id: 'x', parent_id: null, user_id: null }
  });
  ha.results['get_states'] = states;
  const result = await run(['get', 'automations', 'a1']);
  assert.equal(result.exitCode, 0, result.stderr);
  const detail = result.json() as Record<string, unknown>;
  assert.equal(detail['id'], 'a1');
  assert.equal(detail['entity'], 'automation.evening');
  assert.equal(detail['name'], 'Evening');
  assert.equal(detail['state'], 'on');
  assert.equal(detail['lastTriggered'], '2026-01-01T08:00:00.000000+00:00');
  assert.equal(detail['hash'], configHash(config));
  assert.match(result.stdout, /token=REDACTED/);
  assert.doesNotMatch(result.stdout, /abc123/);
});

test('get automations <id> fails not_found for a missing or YAML-defined config', async () => {
  const { run } = await setup();
  const result = await run(['get', 'automations', 'nope']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /not_found: automation "nope" does not exist/);
});

test('get scripts takes the config id from the entity object id', async () => {
  const script = { id: 'notify_all', alias: 'Notify all', sequence: [] };
  const { run, fetch } = await setup(new Map([['script:notify_all', script]]));
  const result = await run(['get', 'scripts', 'notify_all']);
  assert.equal(result.exitCode, 0, result.stderr);
  const detail = result.json() as Record<string, unknown>;
  assert.equal(detail['entity'], 'script.notify_all');
  assert.equal(detail['hash'], configHash(script));
  assert.deepEqual(
    fetch.requests.map((request) => request.url),
    ['https://ha.example/api/config/script/config/notify_all']
  );
});

test('get scripts returns a stored config without a corresponding live entity', async () => {
  const config = { alias: 'Unloaded script', sequence: [] };
  const { run } = await setup(new Map([['script:unloaded', config]]));
  const result = await run(['get', 'scripts', 'unloaded']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { id: 'unloaded', hash: configHash(config), config });
});

test('apply needs exactly one of --file and --delete, before connecting', async () => {
  const { run, ha, fetch } = await setup();
  const neither = await run(['apply', 'automation', 'a1']);
  assert.equal(neither.exitCode, -4);
  assert.match(neither.stderr, /usage_error/);
  const both = await run(['apply', 'automation', 'a1', '--file', 'x.json', '--delete']);
  assert.equal(both.exitCode, -4);
  const badKind = await run(['apply', 'sensor', 'a1', '--file', 'x.json']);
  assert.equal(badKind.exitCode, -4);
  assert.match(badKind.stderr, /<kind> must be/);
  assert.equal(ha.urls.length, 0);
  assert.equal(fetch.requests.length, 0);
});

test('apply rejects a file that is not a JSON object, before connecting', async () => {
  const { run, home, fetch } = await setup();
  await writeFile(join(home, 'cfg.json'), 'not json {');
  const invalid = await run(['apply', 'automation', 'a1', '--file', 'cfg.json']);
  assert.equal(invalid.exitCode, -4);
  assert.match(invalid.stderr, /not valid JSON: YAML is not accepted/);
  await writeFile(join(home, 'cfg.json'), '[1, 2]');
  const array = await run(['apply', 'automation', 'a1', '--file', 'cfg.json']);
  assert.equal(array.exitCode, -4);
  assert.match(array.stderr, /must contain a JSON object/);
  await writeFile(join(home, 'cfg.json'), JSON.stringify({ alias: 'REDACTED' }));
  const placeholder = await run(['apply', 'automation', 'a1', '--file', 'cfg.json']);
  assert.equal(placeholder.exitCode, -4);
  assert.match(placeholder.stderr, /"REDACTED" placeholder/);
  const missing = await run(['apply', 'automation', 'a1', '--file', 'gone.json']);
  assert.equal(missing.exitCode, -4);
  assert.match(missing.stderr, /does not exist/);
  assert.equal(fetch.requests.length, 0);
});

test('apply creates a missing config and verifies the read-back', async () => {
  const configs = new Map<string, unknown>();
  const { run, fetch } = await setup(configs);
  const result = await run(
    ['apply', 'automation', 'evening_lights', '--file', '-'],
    JSON.stringify(automationConfig)
  );
  assert.equal(result.exitCode, 0, result.stderr);
  const output = result.json() as Record<string, unknown>;
  assert.equal(output['operation'], 'create');
  assert.equal(output['kind'], 'automation');
  assert.equal(output['id'], 'evening_lights');
  assert.equal(output['verified'], true);
  assert.equal(output['backupId'], undefined);
  const post = fetch.requests.find((request) => request.init?.method === 'POST');
  assert.deepEqual(JSON.parse(String(post?.init?.body)), automationConfig);
  // HA normalized the save (id + plural keys); the read-back still counts as verified.
  assert.equal(output['hash'], configHash(configs.get('automation:evening_lights')));
});

test('apply updates an existing config, writing a 0600 backup', async () => {
  const existing = saveAsHa('automation', 'a1', automationConfig);
  const { run, state } = await setup(new Map([['automation:a1', existing]]));
  const updated = { ...automationConfig, alias: 'Evening v2' };
  const result = await run(['apply', 'automation', 'a1', '--file', '-'], JSON.stringify(updated));
  assert.equal(result.exitCode, 0, result.stderr);
  const output = result.json() as Record<string, unknown>;
  assert.equal(output['operation'], 'update');
  assert.equal(output['verified'], true);
  const backupId = String(output['backupId']);
  assert.match(backupId, /^20260101T090000Z-[0-9a-f]{6}$/);
  const backupPath = join(state, 'hactl', 'backups', `${backupId}.json`);
  assert.equal((await stat(backupPath)).mode & 0o777, 0o600);
  const backup = JSON.parse(await readFile(backupPath, 'utf8')) as Record<string, unknown>;
  assert.equal(backup['context'], 'home');
  assert.equal(backup['url'], 'https://ha.example');
  assert.equal(backup['kind'], 'automation');
  assert.equal(backup['id'], 'a1');
  assert.deepEqual(backup['config'], existing);
});

test('apply is a noop when the stored config matches, and never writes', async () => {
  const existing = saveAsHa('automation', 'a1', automationConfig);
  const { run, fetch } = await setup(new Map([['automation:a1', existing]]));
  const result = await run(
    ['apply', 'automation', 'a1', '--file', '-'],
    JSON.stringify(automationConfig)
  );
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    operation: 'noop',
    kind: 'automation',
    id: 'a1',
    hash: configHash(existing),
    verified: true
  });
  assert.ok(fetch.requests.every((request) => request.init?.method !== 'POST'));
});

test('apply --if-hash fails conflict on a stale hash or a missing resource', async () => {
  const existing = saveAsHa('automation', 'a1', automationConfig);
  const configs = new Map<string, unknown>([['automation:a1', existing]]);
  const { run, fetch } = await setup(configs);
  const stale = await run(
    ['apply', 'automation', 'a1', '--file', '-', '--if-hash', 'd'.repeat(64)],
    JSON.stringify(automationConfig)
  );
  assert.equal(stale.exitCode, 1);
  assert.match(stale.stderr, /conflict/);
  const absent = await run(
    ['apply', 'automation', 'nope', '--file', '-', '--if-hash', 'd'.repeat(64)],
    JSON.stringify(automationConfig)
  );
  assert.equal(absent.exitCode, 1);
  assert.match(absent.stderr, /conflict/);
  assert.ok(fetch.requests.every((request) => request.init?.method !== 'POST'));
  const match = await run(
    ['apply', 'automation', 'a1', '--file', '-', '--if-hash', configHash(existing)],
    JSON.stringify({ ...automationConfig, alias: 'New' })
  );
  assert.equal(match.exitCode, 0, match.stderr);
});

test('apply rejects an unknown reference, unless it is a template or allowed', async () => {
  const { run, fetch } = await setup();
  const badRef = {
    ...automationConfig,
    action: [{ action: 'light.turn_on', target: { entity_id: 'light.nonexistent' } }]
  };
  const result = await run(['apply', 'automation', 'a1', '--file', '-'], JSON.stringify(badRef));
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /not_found.*light\.nonexistent/);
  const badService = {
    ...automationConfig,
    action: [{ action: 'light.make_it_so', target: { entity_id: 'light.kitchen' } }]
  };
  const service = await run(
    ['apply', 'automation', 'a1', '--file', '-'],
    JSON.stringify(badService)
  );
  assert.equal(service.exitCode, 1);
  assert.match(service.stderr, /not_found.*light\.make_it_so/);
  const templated = {
    ...automationConfig,
    action: [{ action: 'light.turn_on', target: { entity_id: '{{ trigger.entity_id }}' } }]
  };
  const skipped = await run(
    ['apply', 'automation', 'a1', '--file', '-'],
    JSON.stringify(templated)
  );
  assert.equal(skipped.exitCode, 0, skipped.stderr);
  const allowed = await run(
    ['apply', 'automation', 'a1', '--file', '-', '--allow-unknown-refs'],
    JSON.stringify(badRef)
  );
  assert.equal(allowed.exitCode, 0, allowed.stderr);
  assert.equal(fetch.requests.filter((request) => request.init?.method === 'POST').length, 2);
});

test('apply refuses to shadow a YAML-defined config id, also under --dry-run', async () => {
  const { run, ha, fetch, state } = await setup();
  const states = [...(fixtures['get_states'] as unknown[])] as Record<string, unknown>[];
  states.push({
    entity_id: 'automation.yaml_auto',
    state: 'on',
    attributes: { friendly_name: 'YAML auto', id: 'yaml_auto' },
    last_changed: 'x',
    last_reported: 'x',
    last_updated: 'x',
    context: { id: 'x', parent_id: null, user_id: null }
  });
  ha.results['get_states'] = states;
  const result = await run(
    ['apply', 'automation', 'yaml_auto', '--file', '-'],
    JSON.stringify(automationConfig)
  );
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /conflict.*defined in YAML as automation\.yaml_auto/);
  const dry = await run(
    ['apply', 'automation', 'yaml_auto', '--file', '-', '--dry-run'],
    JSON.stringify(automationConfig)
  );
  assert.equal(dry.exitCode, 1);
  assert.match(dry.stderr, /conflict/);
  // script.notify_all exists in fixtures; its config id is the object id.
  const script = await run(
    ['apply', 'script', 'notify_all', '--file', '-'],
    JSON.stringify({ alias: 'x', sequence: [] })
  );
  assert.equal(script.exitCode, 1);
  assert.match(script.stderr, /conflict.*script\.notify_all/);
  assert.ok(fetch.requests.every((request) => request.init?.method !== 'POST'));
  await assert.rejects(readdir(join(state, 'hactl', 'backups')));
  // A create over an id no entity carries still works.
  const created = await run(
    ['apply', 'automation', 'fresh_id', '--file', '-'],
    JSON.stringify(automationConfig)
  );
  assert.equal(created.exitCode, 0, created.stderr);
});

test('apply automation does not check "entity" keys', async () => {
  const { run } = await setup();
  const body = {
    ...automationConfig,
    action: [
      {
        action: 'light.turn_on',
        target: { entity_id: 'light.kitchen' },
        data: { entity: 'sensor.unrelated' }
      }
    ]
  };
  const res = await run(['apply', 'automation', 'a1', '--file', '-'], JSON.stringify(body));
  assert.equal(res.exitCode, 0, res.stderr);
});

test('entity_id all and none are not unknown references', async () => {
  const { run } = await setup();
  const body = {
    ...automationConfig,
    action: [{ action: 'light.turn_on', target: { entity_id: 'all' } }]
  };
  const result = await run(['apply', 'automation', 'a1', '--file', '-'], JSON.stringify(body));
  assert.equal(result.exitCode, 0, result.stderr);
  const none = {
    ...automationConfig,
    action: [{ action: 'light.turn_off', target: { entity_id: 'none' } }]
  };
  const second = await run(['apply', 'automation', 'a2', '--file', '-'], JSON.stringify(none));
  assert.equal(second.exitCode, 0, second.stderr);
});

test('apply --dry-run prints the diff and issues, writing nothing', async () => {
  const existing = saveAsHa('automation', 'a1', automationConfig);
  const { run, fetch, state } = await setup(new Map([['automation:a1', existing]]));
  const next = {
    ...automationConfig,
    alias: 'Evening v2',
    action: [{ action: 'light.turn_on', target: { entity_id: 'light.ghost' } }]
  };
  const result = await run(
    ['apply', 'automation', 'a1', '--file', '-', '--dry-run'],
    JSON.stringify(next)
  );
  assert.equal(result.exitCode, 0, result.stderr);
  const output = result.json() as Record<string, unknown>;
  assert.equal(output['operation'], 'update');
  assert.equal(output['currentHash'], configHash(existing));
  assert.equal(output['nextHash'], configHash(next));
  assert.deepEqual(output['issues'], [
    { path: 'action[0].target.entity_id', kind: 'entity', reference: 'light.ghost' }
  ]);
  assert.ok(
    (output['diff'] as unknown[]).some(
      (entry) => (entry as Record<string, unknown>)['path'] === 'alias'
    )
  );
  assert.ok(fetch.requests.every((request) => request.init?.method === 'GET'));
  await assert.rejects(readdir(join(state, 'hactl', 'backups')));
});

test('apply --dry-run still enforces --if-hash', async () => {
  const existing = saveAsHa('automation', 'a1', automationConfig);
  const { run } = await setup(new Map([['automation:a1', existing]]));
  const result = await run(
    ['apply', 'automation', 'a1', '--file', '-', '--dry-run', '--if-hash', 'd'.repeat(64)],
    JSON.stringify(automationConfig)
  );
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /conflict/);
});

test('apply --delete backs up, deletes and verifies the config is gone', async () => {
  const existing = saveAsHa('automation', 'a1', automationConfig);
  const configs = new Map<string, unknown>([['automation:a1', existing]]);
  const { run } = await setup(configs);
  const result = await run(['apply', 'automation', 'a1', '--delete']);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = result.json() as Record<string, unknown>;
  assert.equal(output['operation'], 'delete');
  assert.match(String(output['backupId']), /^20260101T090000Z-/);
  assert.equal(output['verified'], true);
  assert.equal(configs.has('automation:a1'), false);
  const missing = await run(['apply', 'automation', 'a1', '--delete']);
  assert.equal(missing.exitCode, 1);
  assert.match(missing.stderr, /not_found/);
});

test('guarded delete reports an absent config as not_found and a stale hash as conflict', async () => {
  const existing = saveAsHa('automation', 'a1', automationConfig);
  const { run, fetch, state } = await setup(new Map([['automation:a1', existing]]));
  const guard = ['--delete', '--if-hash', 'd'.repeat(64)];
  const args = ['apply', 'automation', 'missing', ...guard];
  const results = await Promise.all([
    run(args),
    run([...args, '--dry-run']),
    run(['apply', 'automation', 'a1', ...guard])
  ]);
  for (const [index, result] of results.entries()) {
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, index === 2 ? /^conflict:/ : /^not_found:/);
    assert.equal(result.stdout, '');
  }
  assert.ok(fetch.requests.every((request) => request.init?.method === 'GET'));
  await assert.rejects(readdir(join(state, 'hactl', 'backups')));
});

test('apply refuses to back up a config containing the active token', async () => {
  const existing = { ...saveAsHa('automation', 'a1', automationConfig), note: 'abc.def.ghi' };
  const { run, fetch, state } = await setup(new Map([['automation:a1', existing]]));
  const result = await run(
    ['apply', 'automation', 'a1', '--file', '-'],
    JSON.stringify(automationConfig)
  );
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ha_error.*contains the active token/);
  assert.ok(fetch.requests.every((request) => request.init?.method !== 'POST'));
  await assert.rejects(readdir(join(state, 'hactl', 'backups')));
});

test('a refused write fails ha_error hinting at YAML-managed configs', async () => {
  const { run, fetch } = await setup();
  fetch.respond = ({ init }) =>
    (init?.method ?? 'GET') === 'GET'
      ? jsonResponse({ message: 'not found' }, 404)
      : jsonResponse({ message: 'Method not allowed' }, 405);
  const result = await run(
    ['apply', 'automation', 'a1', '--file', '-'],
    JSON.stringify(automationConfig)
  );
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ha_error/);
  assert.match(result.stderr, /editor-managed.*YAML/);
});

test('a non-admin 401 on the config API fails ha_error naming admin', async () => {
  const { run, fetch } = await setup();
  fetch.respond = ({ url, init }) => {
    if (url.endsWith('/api/config')) {
      return jsonResponse(apiConfig);
    }
    return init?.method === 'POST'
      ? jsonResponse({ message: 'unauthorized' }, 401)
      : jsonResponse({ message: 'not found' }, 404);
  };
  const result = await run(
    ['apply', 'automation', 'a1', '--file', '-'],
    JSON.stringify(automationConfig)
  );
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ha_error.*admin token/);
  assert.deepEqual(
    fetch.requests.map((request) => request.init?.method),
    ['GET', 'POST', 'GET']
  );
  assert.ok(fetch.requests.at(-1)?.url.endsWith('/api/config'));
});

test('a token rejected by the config API and /api/config fails unauthorized', async () => {
  const { run, fetch } = await setup();
  fetch.respond = () => jsonResponse({ message: 'unauthorized' }, 401);
  const result = await run(['apply', 'automation', 'a1', '--delete']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^unauthorized: .*token .*was rejected/);
  assert.match(result.stderr, /hint: .*hactl ctx token-set home/);
  assert.deepEqual(
    fetch.requests.map((request) => request.url),
    ['https://ha.example/api/config/automation/config/a1', 'https://ha.example/api/config']
  );
  assert.ok(fetch.requests.every((request) => request.init?.method === 'GET'));
});

test('read-back rejects a changed script ID and names an existing backup only', async () => {
  const verify = async (existing?: { id: string; alias: string; sequence: unknown[] }) => {
    const path = '/api/config/script/config/check_script';
    const { run, fetch, state } = await setup();
    let saved = existing;
    fetch.respond = ({ url, init }) => {
      assert.ok(url.endsWith(path));
      if (init?.method === 'POST') {
        saved = { ...JSON.parse(String(init.body)), id: 'different' };
        return jsonResponse({ result: 'ok' });
      }
      return saved === undefined
        ? jsonResponse({ message: 'not found' }, 404)
        : jsonResponse(saved);
    };
    const result = await run(
      ['apply', 'script', 'check_script', '--file', '-'],
      JSON.stringify({ id: 'script-id', alias: 'After', sequence: [] })
    );
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^ha_error: .*does not match what was sent/);
    if (existing === undefined) {
      assert.doesNotMatch(result.stderr, /hactl rollback/);
      await assert.rejects(readdir(join(state, 'hactl', 'backups')));
    } else {
      const [backup] = await readdir(join(state, 'hactl', 'backups'));
      assert.ok(backup);
      assert.ok(result.stderr.includes(`hactl rollback ${backup.slice(0, -5)}`));
      assert.match(result.stderr, /--dry-run/);
    }
  };
  await Promise.all([verify(), verify({ id: 'script-id', alias: 'Before', sequence: [] })]);
});

async function backupForRollback(state: string, overrides: Partial<EditorBackup> = {}) {
  const backup = {
    backupId: '20251231T000000Z-aabbcc',
    context: 'home',
    url: 'https://ha.example',
    kind: 'automation' as const,
    id: 'a1',
    createdAt: '2025-12-31T00:00:00.000Z',
    config: automationConfig,
    ...overrides
  };
  const folder = join(state, 'hactl', 'backups');
  await mkdir(folder, { recursive: true });
  await writeBackup(folder, backup);
  return backup.backupId;
}

test('rollback restores a backup with read-back verification', async () => {
  const existing = { ...automationConfig, alias: 'Current' };
  const configs = new Map<string, unknown>([['automation:a1', existing]]);
  const { run, state, fetch } = await setup(configs);
  const backup = await backupForRollback(state);
  const result = await run(['rollback', backup, '--if-hash', configHash(existing)]);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = result.json() as Record<string, unknown>;
  assert.deepEqual(Object.keys(output).sort(), ['hash', 'id', 'kind', 'operation', 'verified']);
  assert.equal(output['operation'], 'rollback');
  assert.equal(output['verified'], true);
  const restored = saveAsHa('automation', 'a1', automationConfig);
  assert.equal(output['hash'], configHash(restored));
  assert.deepEqual(configs.get('automation:a1'), restored);
  assert.deepEqual(
    fetch.requests.map(({ init }) => init?.method),
    ['GET', 'POST', 'GET']
  );
});

test('rollback fails not_found without a backup and usage_error on a target mismatch', async () => {
  const { run, state, fetch, ha } = await setup();
  const missing = await run(['rollback', 'nope', '--if-absent']);
  assert.equal(missing.exitCode, 1);
  assert.match(missing.stderr, /not_found/);
  const backup = await backupForRollback(state, { context: 'other' });
  const mismatched = await run(['rollback', backup, '--if-absent']);
  assert.equal(mismatched.exitCode, -4);
  assert.match(mismatched.stderr, /usage_error.*"other"/);
  assert.match(mismatched.stderr, /\nhint: Set HACTL_CONTEXT to "other"/);
  await backupForRollback(state, { url: 'https://other.example' });
  const wrongUrl = await run(['rollback', backup, '--dry-run']);
  assert.equal(wrongUrl.exitCode, -4);
  assert.match(wrongUrl.stderr, /usage_error.*URL recorded in the backup/);
  // The check runs before any config request: only the context resolution happened.
  assert.equal(fetch.requests.length, 0);
  assert.equal(ha.urls.length, 0);
});

test('rollback validates its guard flags before connecting', async () => {
  const { run, state, fetch, ha } = await setup();
  const backup = await backupForRollback(state);
  const hash = configHash(automationConfig);
  const invalidFlags = [
    [],
    ['--if-hash', hash, '--if-absent'],
    ['--dry-run', '--if-hash', hash],
    ['--dry-run', '--if-absent'],
    ['--if-hash', 'invalid']
  ];
  await Promise.all(
    invalidFlags.map(async (flags) => {
      const result = await run(['rollback', backup, ...flags]);
      assert.equal(result.exitCode, -4);
      assert.match(result.stderr, /usage_error/);
    })
  );
  assert.equal(fetch.requests.length, 0);
  assert.equal(ha.urls.length, 0);
});

test('rollback --dry-run previews the restore without writing', async () => {
  const existing = { ...saveAsHa('automation', 'a1', automationConfig), alias: 'Current' };
  const configs = new Map<string, unknown>([['automation:a1', existing]]);
  const { run, state, fetch } = await setup(configs);
  const backup = await backupForRollback(state, {
    config: { ...automationConfig, alias: 'Backup', password: 'a-private-value' }
  });
  const result = await run(['rollback', backup, '--dry-run']);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = result.json() as Record<string, unknown>;
  assert.equal(output['operation'], 'rollback');
  assert.equal(output['currentHash'], configHash(existing));
  assert.equal(output['currentAbsent'], undefined);
  assert.match(result.stdout, /REDACTED/);
  assert.doesNotMatch(result.stdout, /a-private-value/);
  assert.deepEqual(configs.get('automation:a1'), existing);
  assert.ok(fetch.requests.every((request) => request.init?.method === 'GET'));
});

test('rollback refuses to overwrite an edit newer than the preview', async () => {
  const configs = new Map<string, unknown>([['automation:a1', automationConfig]]);
  const { run, state, fetch } = await setup(configs);
  const backup = await backupForRollback(state);
  const preview = await run(['rollback', backup, '--dry-run']);
  assert.equal(preview.exitCode, 0, preview.stderr);
  const hash = (preview.json() as { currentHash: string }).currentHash;
  const newer = { ...automationConfig, alias: 'Newer' };
  configs.set('automation:a1', newer);
  const stale = await run(['rollback', backup, '--if-hash', hash]);
  assert.equal(stale.exitCode, 1);
  assert.match(stale.stderr, /^conflict: .*changed since/);
  const present = await run(['rollback', backup, '--if-absent']);
  assert.equal(present.exitCode, 1);
  assert.match(present.stderr, /^conflict: .*exists/);
  assert.deepEqual(configs.get('automation:a1'), newer);
  assert.ok(fetch.requests.every(({ init }) => init?.method === 'GET'));
});

test('rollback preview shows webhook ID changes without exposing either ID', async () => {
  const withWebhook = (webhookId: string) => ({
    ...automationConfig,
    trigger: [{ trigger: 'webhook', webhook_id: webhookId }]
  });
  const current = withWebhook('private-current-webhook');
  const configs = new Map<string, unknown>([['automation:a1', current]]);
  const { run, state } = await setup(configs);
  const backup = await backupForRollback(state, {
    config: withWebhook('private-backup-webhook')
  });
  const result = await run(['rollback', backup, '--dry-run']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual((result.json() as { diff: unknown }).diff, [
    { path: 'triggers[0].webhook_id', before: 'REDACTED', after: 'REDACTED' }
  ]);
  assert.doesNotMatch(result.stdout, /private-(current|backup)-webhook/);
});

test('rollback previews confirmed absence and restores only with --if-absent', async () => {
  const { run, state, fetch } = await setup();
  const backup = await backupForRollback(state);
  const preview = await run(['rollback', backup, '--dry-run']);
  assert.equal(preview.exitCode, 0, preview.stderr);
  const output = preview.json() as Record<string, unknown>;
  assert.equal(output['currentHash'], undefined);
  assert.equal(output['currentAbsent'], true);
  const stale = await run(['rollback', backup, '--if-hash', configHash(automationConfig)]);
  assert.equal(stale.exitCode, 1);
  assert.match(stale.stderr, /^conflict: .*does not exist/);
  const result = await run(['rollback', backup, '--if-absent']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    operation: 'rollback',
    kind: 'automation',
    id: 'a1',
    hash: configHash(saveAsHa('automation', 'a1', automationConfig)),
    verified: true
  });
  assert.deepEqual(
    fetch.requests.map(({ init }) => init?.method),
    ['GET', 'GET', 'GET', 'GET', 'POST', 'GET']
  );
});

test('rollback refuses unavailable reads rather than reporting absence', async () => {
  const unavailable = [
    () => new Response('404: Not Found', { status: 404 }),
    () => jsonResponse({ message: 'not found' }, 404),
    () => jsonResponse(null),
    () => jsonResponse({ message: 'server error' }, 503)
  ];
  await Promise.all(
    unavailable.map(async (response) => {
      const { run, state, fetch, ha } = await setup();
      const backup = await backupForRollback(state);
      fetch.respond = response;
      const results = await Promise.all(
        ['--dry-run', '--if-absent'].map((flag) => run(['rollback', backup, flag]))
      );
      for (const result of results) {
        assert.equal(result.exitCode, 1);
        assert.match(result.stderr, /^ha_error:/);
        assert.equal(result.stdout, '');
      }
      assert.ok(fetch.requests.every(({ init }) => init?.method === 'GET'));
      assert.equal(ha.urls.length, 0);
    })
  );
});

test('rollback refuses to restore an absent editor config over a YAML-defined ID', async () => {
  const { run, state, fetch } = await setup();
  const backup = await backupForRollback(state, { kind: 'script', id: 'notify_all' });
  const result = await run(['rollback', backup, '--if-absent']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^conflict: .*defined in YAML as script\.notify_all/);
  assert.deepEqual(
    fetch.requests.map(({ init }) => init?.method),
    ['GET']
  );
});

test('rollback rechecks absence after checking for a YAML collision', async () => {
  const configs = new Map<string, unknown>();
  const { run, state, fetch, ha } = await setup(configs);
  const backup = await backupForRollback(state);
  const newer = { ...automationConfig, alias: 'Newer' };
  ha.onCommand = (command) => {
    if (command === 'get_states') {
      configs.set('automation:a1', newer);
    }
  };
  const result = await run(['rollback', backup, '--if-absent']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^conflict: .*exists/);
  assert.deepEqual(configs.get('automation:a1'), newer);
  assert.deepEqual(
    fetch.requests.map(({ init }) => init?.method),
    ['GET', 'GET']
  );
});

test('rollback detects a YAML script collision by config key after an entity rename', async () => {
  const { run, state, fetch, ha } = await setup();
  const backup = await backupForRollback(state, {
    kind: 'script',
    id: 'original_script_key',
    config: { alias: 'Script', sequence: [] }
  });
  ha.results['config/entity_registry/list'] = [
    { entity_id: 'script.notify_all', platform: 'script', unique_id: 'original_script_key' }
  ];
  const result = await run(['rollback', backup, '--if-absent']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /^conflict: .*defined in YAML as script\.notify_all/);
  assert.ok(fetch.requests.every(({ init }) => init?.method === 'GET'));
});

test('configHash ignores key order; sameConfig tolerates HA save normalization', () => {
  const a = { b: 1, a: { y: [1, { z: 2, w: 3 }] } };
  const b = { a: { y: [1, { w: 3, z: 2 }] }, b: 1 };
  assert.equal(configHash(a), configHash(b));
  assert.match(configHash(a), /^[0-9a-f]{64}$/);
  const saved = saveAsHa('automation', 'a1', automationConfig);
  assert.equal(sameConfig('automation', saved, automationConfig), true);
  assert.equal(sameConfig('scene', { id: 'scene-id', entities: {} }, { entities: {} }), true);
  assert.equal(sameConfig('scene', { id: 'scene-id' }, { id: 'other' }), false);
  assert.equal(sameConfig('automation', saved, { ...automationConfig, id: 'other' }), false);
  assert.equal(sameConfig('automation', automationConfig, saved), false);
  assert.equal(sameConfig('automation', { triggers: [] }, { trigger: [1], triggers: [] }), false);
  assert.equal(
    sameConfig('script', { id: 's1', sequence: [] }, { id: 'other', sequence: [] }),
    false
  );
  assert.equal(sameConfig('script', { id: 's1', sequence: [] }, { sequence: [] }), false);
  assert.equal(sameConfig('automation', saved, { ...automationConfig, alias: 'changed' }), false);
});

test('sameConfig tolerates HA renaming service to action in nested steps', () => {
  const nested = {
    trigger: [{ platform: 'state', entity_id: 'light.kitchen' }],
    action: [
      { service: 'light.turn_on' },
      {
        choose: [
          {
            conditions: [{ condition: 'state', entity_id: 'sun.sun', state: 'above_horizon' }],
            sequence: [{ service: 'notify.notify', data: { service: 'html5' } }]
          }
        ],
        default: [{ service: 'light.turn_off' }]
      }
    ]
  };
  assert.equal(sameConfig('automation', saveAsHa('automation', 'a9', nested), nested), true);
  const script = {
    alias: 'S',
    sequence: [
      { service: 'light.turn_on' },
      { repeat: { count: 2, sequence: [{ service: 'script.bell' }] } }
    ]
  };
  assert.equal(sameConfig('script', saveAsHa('script', 's9', script), script), true);
  // a `service` key under a payload key is not renamed: those bodies must not compare equal
  const withData = { sequence: [{ action: 'x.y', data: { service: 'html5' } }] };
  const savedData = { sequence: [{ action: 'x.y', data: { action: 'html5' } }] };
  assert.equal(sameConfig('script', savedData, withData), false);
});

test('referencesOf collects only dotted service ids', () => {
  const refs = referencesOf({
    action: [
      { action: 'light.turn_on' },
      { action: 'toggle' },
      { service: 'x' },
      {
        action: 'notify.notify',
        data: { actions: [{ action: 'URI', uri: '/lovelace/0' }], service: 'html5' }
      }
    ],
    tap_action: { action: 'toggle' }
  });
  assert.deepEqual(
    refs.filter((ref) => ref.kind === 'service').map((ref) => ref.id),
    ['light.turn_on', 'notify.notify']
  );
});

test('referencesOf walks literals, skips templates; configDiff lists changes', () => {
  const refs = referencesOf({
    trigger: [{ platform: 'state', entity_id: ['light.a', '{{ x }}'] }],
    target: { area_id: 'kitchen', device_id: 'dev-1' },
    action: [{ action: 'light.turn_on', service: 'script.run' }]
  });
  assert.deepEqual(
    refs.map(({ path, kind, id }) => ({ path, kind, id })),
    [
      { path: 'trigger[0].entity_id', kind: 'entity', id: 'light.a' },
      { path: 'target.area_id', kind: 'area', id: 'kitchen' },
      { path: 'target.device_id', kind: 'device', id: 'dev-1' },
      { path: 'action[0].action', kind: 'service', id: 'light.turn_on' },
      { path: 'action[0].service', kind: 'service', id: 'script.run' }
    ]
  );
  assert.deepEqual(configDiff({ a: 1, b: { c: 2 } }, { a: 2, d: 3 }), [
    { path: 'a', before: 1, after: 2 },
    { path: 'b', before: { c: 2 } },
    { path: 'd', after: 3 }
  ]);
});

test('configDiffByElement reports an inserted step and leaves later steps alone', () => {
  const step = (alias: string, action = 'light.turn_on') => ({
    alias,
    action,
    target: { entity_id: 'light.a' }
  });
  assert.deepEqual(
    configDiffByElement(
      { actions: [step('a'), step('b'), step('c')] },
      { actions: [step('a'), step('x', 'notify.notify'), step('b'), step('c')] }
    ),
    [{ path: 'actions[1]', change: 'inserted', after: step('x', 'notify.notify') }]
  );
});

test('configDiffByElement pairs a split step and reports only real changes', () => {
  const live = {
    actions: [
      { alias: 'start', action: 'light.turn_on', target: { entity_id: 'light.a' } },
      { alias: 'vars', variables: { a: 1, b: 2 } },
      { alias: 'mid', action: 'light.turn_off', target: { entity_id: 'light.a' } },
      { alias: 'end', action: 'notify.notify', data: { message: 'hi' } }
    ]
  };
  const local = {
    actions: [
      { alias: 'start', action: 'light.turn_on', target: { entity_id: 'light.a' } },
      { alias: 'vars', variables: { a: 1 } },
      { alias: 'vars-2', variables: { b: 2 } },
      { alias: 'middle', action: 'light.turn_off', target: { entity_id: 'light.a' } },
      { alias: 'finish', action: 'notify.notify', data: { message: 'hi' } }
    ]
  };
  assert.deepEqual(configDiffByElement(live, local), [
    { path: 'actions[1].variables.b', before: 2 },
    {
      path: 'actions[2]',
      change: 'inserted',
      after: { alias: 'vars-2', variables: { b: 2 } }
    },
    {
      path: 'actions[3].alias',
      livePath: 'actions[2].alias',
      before: 'mid',
      after: 'middle'
    },
    {
      path: 'actions[4].alias',
      livePath: 'actions[3].alias',
      before: 'end',
      after: 'finish'
    }
  ]);
});

test('configDiffByElement reports a swap as a move and a changed move as remove plus insert', () => {
  assert.deepEqual(configDiffByElement({ s: ['a', 'b'] }, { s: ['b', 'a'] }), [
    { path: 's[1]', livePath: 's[0]', change: 'moved' }
  ]);
  assert.deepEqual(configDiffByElement({ s: ['a', 'b'] }, { s: ['b2', 'a'] }), [
    { path: 's[0]', change: 'inserted', after: 'b2' },
    { livePath: 's[1]', change: 'removed', before: 'b' }
  ]);
});

test('configDiffByElement matches elements inside nested lists', () => {
  const live = {
    actions: [
      {
        alias: 'pick',
        choose: [
          {
            conditions: [{ condition: 'state', entity_id: 'light.a', state: 'on' }],
            sequence: [{ action: 'light.turn_on' }, { action: 'light.turn_off' }]
          }
        ]
      }
    ]
  };
  const local = {
    actions: [
      {
        alias: 'pick',
        choose: [
          {
            conditions: [{ condition: 'state', entity_id: 'light.a', state: 'on' }],
            sequence: [
              { action: 'light.turn_on' },
              { action: 'notify.notify' },
              { action: 'light.turn_off' }
            ]
          }
        ]
      }
    ]
  };
  assert.deepEqual(configDiffByElement(live, local), [
    {
      path: 'actions[0].choose[0].sequence[1]',
      change: 'inserted',
      after: { action: 'notify.notify' }
    }
  ]);
});

test('configDiffByElement redacts values inside inserted elements', () => {
  const diff = configDiffByElement(
    { sequence: [{ action: 'light.turn_on' }] },
    {
      sequence: [
        { action: 'light.turn_on' },
        { action: 'shell_command.run', data: { password: 's3cret', note: 'zz-tok-own' } }
      ]
    },
    new Secret('tok-own')
  );
  assert.deepEqual(diff, [
    {
      path: 'sequence[1]',
      change: 'inserted',
      after: { action: 'shell_command.run', data: { password: 'REDACTED', note: 'zz-REDACTED' } }
    }
  ]);
  assert.doesNotMatch(JSON.stringify(diff), /s3cret|tok-own/);
});

test('configDiffByElement falls back to positional pairing beyond the element cap', () => {
  const live = { seq: Array.from({ length: 101 }, (_, i) => i) };
  const local = { seq: Array.from({ length: 100 }, (_, i) => i + 1) };
  const diff = configDiffByElement(live, local);
  assert.equal(diff.length, 101);
  assert.deepEqual(diff[0], { path: 'seq[0]', before: 0, after: 1 });
  assert.deepEqual(diff[99], { path: 'seq[99]', before: 99, after: 100 });
  assert.deepEqual(diff[100], { livePath: 'seq[100]', change: 'removed', before: 100 });
});
