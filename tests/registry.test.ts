import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ContextDefinition } from '../src/contexts.ts';
import { FakeHa, FakeKeychain, haFixtures, hactl, tempDir } from './helpers.ts';

const fixtures = await haFixtures();

const homeContext: ContextDefinition = {
  name: 'home',
  url: 'https://ha.example',
  install: { type: 'haos' }
};

const REGISTRY_COMMAND =
  /^config\/(area|floor|label|entity|device)_registry\/(create|update|delete|remove)$/;

/** A per-entity answer for `config/entity_registry/get`; `applyWrites` keeps it current. */
interface EntityGets {
  readonly byId: Record<string, Record<string, unknown>>;
}

function entityGets(map: Record<string, Record<string, unknown>>): EntityGets {
  return { byId: map };
}

/** Answers `config/entity_registry/get` per entity_id from the registry list. */
function entityGetsInstall(ha: FakeHa, list: readonly Record<string, unknown>[]): EntityGets {
  const gets = entityGets(
    Object.fromEntries(list.map((record) => [record['entity_id'] as string, record]))
  );
  const previous = ha.onCommand;
  ha.onCommand = (command) => {
    previous(command);
    if (command === 'config/entity_registry/get') {
      const wanted = (ha.sent[ha.sent.length - 1] as Record<string, unknown>)[
        'entity_id'
      ] as string;
      const record = gets.byId[wanted];
      if (record === undefined) {
        ha.failures[command] = { code: 'not_found', message: 'Entity not found' };
      } else {
        delete ha.failures[command];
        ha.results[command] = record;
      }
    }
  };
  return gets;
}

/** Applies a write message to the fake registry lists, like HA does. */
function applyWrites(ha: FakeHa, gets?: EntityGets): void {
  ha.onCommand = (command) => {
    const message = ha.sent[ha.sent.length - 1] as Record<string, unknown>;
    if (command === 'config/entity_registry/get') {
      if (gets !== undefined) {
        const wanted = message['entity_id'] as string;
        const record = gets.byId[wanted];
        if (record === undefined) {
          ha.failures[command] = { code: 'not_found', message: 'Entity not found' };
        } else {
          delete ha.failures[command];
          ha.results[command] = record;
        }
      }
      return;
    }
    const match = REGISTRY_COMMAND.exec(command);
    if (match === null) {
      return;
    }
    const kind = match[1] as string;
    const op = match[2] as string;
    const listKey = `config/${kind}_registry/list`;
    const list = ha.results[listKey] as Record<string, unknown>[];
    const paramKey = `${kind}_id`;
    const idKey = kind === 'device' ? 'id' : kind === 'entity' ? 'entity_id' : paramKey;
    if (op === 'create') {
      const entry = { [`${kind}_id`]: `new_${kind}`, modified_at: 99, ...message };
      delete entry['type'];
      delete entry['id'];
      entry[paramKey] = `new_${kind}`;
      ha.results[command] = entry;
      ha.results[listKey] = [...list, entry];
      return;
    }
    if (op === 'delete' || op === 'remove') {
      ha.results[command] = {};
      ha.results[listKey] = list.filter((record) => record[idKey] !== message[paramKey]);
      if (kind === 'entity' && gets !== undefined) {
        delete gets.byId[message[paramKey] as string];
      }
      return;
    }
    const changes = { ...message };
    delete changes['type'];
    delete changes['id'];
    delete changes[paramKey];
    ha.results[listKey] = list.map((record) => {
      if (record[idKey] !== message[paramKey]) {
        return record;
      }
      const merged = Object.assign({}, record, changes, {
        modified_at: ((record['modified_at'] as number | undefined) ?? 0) + 1
      });
      if (kind === 'entity' && changes['new_entity_id'] !== undefined) {
        merged['entity_id'] = changes['new_entity_id'];
      }
      return merged;
    });
    ha.results[command] = {
      entity_entry: { entity_id: changes['new_entity_id'] ?? message[paramKey] }
    };
    if (kind === 'entity') {
      const stored =
        gets?.byId[message[paramKey] as string] ??
        (ha.results['config/entity_registry/get'] as Record<string, unknown>);
      const updated = {
        ...stored,
        ...changes,
        entity_id: (changes['new_entity_id'] ?? stored['entity_id']) as string,
        modified_at: ((stored['modified_at'] as number | undefined) ?? 0) + 1
      };
      if (gets !== undefined) {
        delete gets.byId[message[idKey] as string];
        gets.byId[updated['entity_id'] as string] = updated;
      }
      ha.results['config/entity_registry/get'] = updated;
    }
  };
}

async function setup() {
  const home = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'contexts.json'), JSON.stringify({ contexts: [homeContext] }));
  await writeFile(join(folder, 'config.json'), JSON.stringify({ context: 'home' }));
  const keychain = new FakeKeychain();
  const ha = new FakeHa();
  keychain.tokens.set('home', ha.token);
  ha.results = { ...fixtures };
  const run = (args: readonly string[], stdin?: string) =>
    hactl(['apply', ...args], {
      home,
      keychain,
      ha,
      ...(stdin === undefined ? {} : { stdin })
    });
  return { run, ha };
}

const sentOf = (ha: FakeHa, type: string): Record<string, unknown>[] =>
  ha.sent.filter((message) => message['type'] === type);

// --- usage errors, before any connection ---

test('missing, conflicting and invalid input fails before connecting', async () => {
  const { run, ha } = await setup();
  await Promise.all(
    [
      // A file kind needs exactly one of --file or --delete.
      ['area', 'kitchen'],
      ['area', 'kitchen', '--file', '-', '--delete'],
      // Devices cannot be deleted.
      ['device', 'dev-plug', '--delete'],
      // Entities cannot be created or addressed without an entity ID.
      ['entity', 'not-an-id', '--file', '-'],
      ['entity', 'not-an-id', '--delete'],
      // A non-mapping file is refused at parse.
      ['area', 'kitchen', '--file', '-'],
      // --if-hash must be a sha256.
      ['area', 'kitchen', '--delete', '--if-hash', 'not-a-hash']
    ].map(async (args) => {
      const result = await run(args, args.includes('--file') ? '[]' : undefined);
      assert.equal(result.stdout, '', args.join(' '));
      assert.match(result.stderr, /^usage_error/, args.join(' '));
    })
  );
  assert.deepEqual(ha.urls, []);
});

test('invalid file fields and values fail usage_error once live is read', async () => {
  const { run, ha } = await setup();
  entityGetsInstall(ha, ha.results['config/entity_registry/list'] as Record<string, unknown>[]);
  await Promise.all(
    (
      [
        [['floor', 'attic'], '{"level":1.5}'],
        [['entity', 'light.kitchen'], '{"entityId":"bad-id"}'],
        [['entity', 'light.kitchen'], '{"entityId":null}']
      ] as const
    ).map(async ([args, stdin]) => {
      const result = await run([...args, '--file', '-'], stdin);
      assert.equal(result.stdout, '', args.join(' '));
      assert.match(result.stderr, /^usage_error/, args.join(' '));
    })
  );
});

test('unknown fields in the file fail with usage_error', async () => {
  const { run, ha } = await setup();
  entityGetsInstall(ha, ha.results['config/entity_registry/list'] as Record<string, unknown>[]);
  const result = await run(
    ['area', 'kitchen', '--file', '-'],
    JSON.stringify({ name: 'X', bogus: 1 })
  );
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^usage_error: unknown area field "bogus"/);
  const entity = await run(['entity', 'light.kitchen', '--file', '-'], '{"floor":"ground"}');
  assert.match(entity.stderr, /^usage_error: unknown entity field "floor"/);
});

// --- area / floor / label ---

test('area create previews the file form and writes only the given fields', async () => {
  const { run, ha } = await setup();
  applyWrites(ha);
  const file = JSON.stringify({
    name: 'Bedroom',
    floor: 'ground',
    aliases: ['chamber'],
    labels: ['night']
  });
  const preview = await run(['area', 'bedroom', '--file', '-', '--dry-run'], file);
  assert.equal(preview.exitCode, 0, preview.stderr);
  const plan = preview.json() as Record<string, unknown>;
  assert.equal(plan['operation'], 'create');
  assert.equal(plan['kind'], 'area');
  assert.equal(plan['id'], 'bedroom');
  assert.equal(plan['hash'], undefined, 'an absent item has no live hash');
  assert.deepEqual(plan['issues'], []);
  const done = await run(['area', 'bedroom', '--file', '-'], file);
  assert.equal(done.exitCode, 0, done.stderr);
  const sent = sentOf(ha, 'config/area_registry/create');
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], {
    id: sent[0]!['id'],
    type: 'config/area_registry/create',
    name: 'Bedroom',
    floor_id: 'ground',
    aliases: ['chamber'],
    labels: ['night']
  });
  const written = done.json() as Record<string, unknown>;
  assert.equal(written['operation'], 'create');
  // HA derives the id from the name; the fake assigns new_area.
  assert.equal(written['id'], 'new_area');
  assert.equal(written['verified'], true);
  assert.equal(typeof written['hash'], 'string');
});

test('creating without a name in the file is a usage error', async () => {
  const { run, ha } = await setup();
  const result = await run(['area', 'bedroom', '--file', '-'], '{"icon":"mdi:bed"}');
  assert.equal(result.exitCode, -4);
  assert.match(result.stderr, /usage_error.*requires "name"/);
  assert.equal(sentOf(ha, 'config/area_registry/create').length, 0);
});

test('area update merges: present fields set, null clears, omitted fields keep', async () => {
  const { run, ha } = await setup();
  applyWrites(ha);
  // Give living a label so clearing labels actually changes it.
  const areas = ha.results['config/area_registry/list'] as Record<string, unknown>[];
  ha.results['config/area_registry/list'] = areas.map((record) =>
    record['area_id'] === 'living' ? Object.assign({}, record, { labels: ['night'] }) : record
  );
  const file = JSON.stringify({
    floor: null,
    icon: 'mdi:sofa',
    aliases: ['parlor', 'lounge'],
    labels: null
  });
  const preview = await run(['area', 'living', '--file', '-', '--dry-run'], file);
  const plan = preview.json() as Record<string, unknown>;
  assert.equal(plan['operation'], 'update');
  const done = await run(['area', 'living', '--file', '-'], file);
  assert.equal(done.exitCode, 0, done.stderr);
  const sent = sentOf(ha, 'config/area_registry/update')[0]!;
  assert.equal(sent['area_id'], 'living');
  assert.equal(sent['floor_id'], null);
  assert.equal(sent['icon'], 'mdi:sofa');
  assert.deepEqual(sent['aliases'], ['parlor', 'lounge']);
  assert.deepEqual(sent['labels'], []);
  assert.equal('name' in sent, false, 'an omitted field is not written');
});

test('area delete lists the affected devices and entities and confirms removal', async () => {
  const { run, ha } = await setup();
  applyWrites(ha);
  const preview = await run(['area', 'kitchen', '--delete', '--dry-run']);
  const plan = preview.json() as Record<string, unknown>;
  assert.equal(plan['operation'], 'delete');
  assert.equal(plan['kind'], 'area');
  assert.match(plan['hash'] as string, /^[0-9a-f]{64}$/);
  assert.deepEqual(plan['affected'], { device: ['dev-kitchen'] });
  const done = await run(['area', 'kitchen', '--delete']);
  assert.equal(done.exitCode, 0, done.stderr);
  const written = done.json() as Record<string, unknown>;
  assert.equal(written['operation'], 'delete');
  assert.equal(written['hash'], undefined, 'a delete has no hash');
  assert.equal(written['verified'], true);
  assert.equal(sentOf(ha, 'config/area_registry/delete')[0]!['area_id'], 'kitchen');
});

test('a delete that leaves the record behind reports it', async () => {
  const { run, ha } = await setup();
  ha.results['config/floor_registry/delete'] = {};
  const done = await run(['floor', 'attic', '--delete']);
  assert.equal(done.exitCode, 1);
  assert.match(done.stderr, /ha_error.*still exists/);
});

test('floor create and update handle level, icon and aliases', async () => {
  const { run, ha } = await setup();
  applyWrites(ha);
  const created = await run(
    ['floor', 'cellar', '--file', '-', '--dry-run'],
    '{"name":"Cellar","level":-1}'
  );
  const createdPlan = created.json() as Record<string, unknown>;
  assert.equal(createdPlan['operation'], 'create');
  const preview = await run(
    ['floor', 'attic', '--file', '-', '--dry-run'],
    '{"level":null,"icon":null,"aliases":null}'
  );
  const plan = preview.json() as Record<string, unknown>;
  assert.equal(plan['operation'], 'update');
  const done = await run(
    ['floor', 'attic', '--file', '-'],
    '{"level":null,"icon":null,"aliases":null}'
  );
  assert.equal(done.exitCode, 0, done.stderr);
  const sent = sentOf(ha, 'config/floor_registry/update')[0]!;
  assert.equal(sent['icon'], null);
  assert.deepEqual(sent['aliases'], []);
});

test('label create, update and delete cover color, description and label removal', async () => {
  const { run, ha } = await setup();
  applyWrites(ha);
  const done = await run(
    ['label', 'holiday', '--file', '-'],
    '{"name":"Holiday","color":"#336699","icon":"mdi:tag"}'
  );
  assert.equal(done.exitCode, 0, done.stderr);
  const sent = sentOf(ha, 'config/label_registry/create')[0]!;
  assert.equal(sent['name'], 'Holiday');
  assert.equal(sent['color'], '#336699');

  const updated = await run(['label', 'night', '--file', '-'], '{"color":null,"description":null}');
  assert.equal(updated.exitCode, 0, updated.stderr);
  const update = sentOf(ha, 'config/label_registry/update')[0]!;
  assert.equal(update['color'], null);
  assert.equal(update['description'], null);

  const preview = await run(['label', 'night', '--delete', '--dry-run']);
  const del = preview.json() as Record<string, unknown>;
  assert.equal(del['operation'], 'delete');
});

test('an unknown target fails not_found', async () => {
  const { run, ha } = await setup();
  entityGetsInstall(ha, ha.results['config/entity_registry/list'] as Record<string, unknown>[]);
  await Promise.all(
    [
      // area creates when the id is absent, so only delete is not_found
      ['area', 'nowhere', '--delete'],
      ['entity', 'light.missing', '--file', '-'],
      ['device', 'dev-missing', '--file', '-']
    ].map(async (args, index) => {
      const result = await run(args, index === 0 ? undefined : '{}');
      assert.equal(result.exitCode, 1, args.join(' '));
      assert.match(result.stderr, /not_found.*"(nowhere|light\.missing|dev-missing)"/);
    })
  );
  assert.equal(sentOf(ha, 'config/area_registry/update').length, 0);
});

test('an entity without a registry entry says so, naming unique IDs', async () => {
  const { run, ha } = await setup();
  entityGetsInstall(ha, ha.results['config/entity_registry/list'] as Record<string, unknown>[]);
  const result = await run(['entity', 'light.noentry', '--file', '-'], '{"name":"X"}');
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /not_found: entity "light\.noentry" has no registry entry/);
  assert.match(result.stderr, /Only entities with a unique ID are in the registry/);
});

// --- references ---

test('unknown floor, area and label references fail not_found before any write', async () => {
  const { run, ha } = await setup();
  const floor = await run(['area', 'kitchen', '--file', '-'], '{"floor":"space"}');
  assert.equal(floor.exitCode, 1);
  assert.match(floor.stderr, /not_found.*floor "space"/);
  const label = await run(['area', 'kitchen', '--file', '-'], '{"labels":["odd"]}');
  assert.equal(label.exitCode, 1);
  assert.match(label.stderr, /not_found.*label "odd"/);
  entityGetsInstall(ha, ha.results['config/entity_registry/list'] as Record<string, unknown>[]);
  const entity = await run(['entity', 'light.kitchen', '--file', '-'], '{"area":"space"}');
  assert.equal(entity.exitCode, 1);
  assert.match(entity.stderr, /not_found.*area "space"/);
  const device = await run(['device', 'dev-plug', '--file', '-'], '{"labels":["odd"]}');
  assert.equal(device.exitCode, 1);
  assert.match(device.stderr, /not_found.*label "odd"/);
  for (const type of [
    'config/area_registry/update',
    'config/entity_registry/update',
    'config/device_registry/update'
  ]) {
    assert.equal(sentOf(ha, type).length, 0, type);
  }
});

test('--dry-run lists unknown references in issues; --allow-unknown-refs writes anyway', async () => {
  const { run, ha } = await setup();
  applyWrites(ha);
  const preview = await run(['area', 'kitchen', '--file', '-', '--dry-run'], '{"floor":"space"}');
  assert.equal(preview.exitCode, 0, preview.stderr);
  const plan = preview.json() as Record<string, unknown>;
  assert.deepEqual(plan['issues'], [{ path: 'floor', kind: 'floor', reference: 'space' }]);
  assert.equal(sentOf(ha, 'config/area_registry/update').length, 0);
  const done = await run(
    ['area', 'kitchen', '--file', '-', '--allow-unknown-refs'],
    '{"floor":"space"}'
  );
  assert.equal(done.exitCode, 0, done.stderr);
  assert.equal(sentOf(ha, 'config/area_registry/update').length, 1);
});

// --- entity updates ---

test('entity update sends every field and verifies by read-back', async () => {
  const { run, ha } = await setup();
  const gets = entityGetsInstall(
    ha,
    ha.results['config/entity_registry/list'] as Record<string, unknown>[]
  );
  applyWrites(ha, gets);
  const file = JSON.stringify({
    name: 'Ceiling spots',
    icon: 'mdi:ceiling-light',
    area: 'kitchen',
    labels: ['night'],
    aliases: ['spots'],
    hidden: true,
    disabled: true
  });
  const preview = await run(['entity', 'light.kitchen', '--file', '-', '--dry-run'], file);
  const plan = preview.json() as Record<string, unknown>;
  assert.equal(plan['operation'], 'update');
  const done = await run(['entity', 'light.kitchen', '--file', '-'], file);
  assert.equal(done.exitCode, 0, done.stderr);
  const sent = sentOf(ha, 'config/entity_registry/update')[0]!;
  assert.equal(sent['entity_id'], 'light.kitchen');
  assert.equal(sent['name'], 'Ceiling spots');
  assert.equal(sent['area_id'], 'kitchen');
  assert.deepEqual(sent['labels'], ['night']);
  assert.deepEqual(sent['aliases'], ['spots']);
  assert.equal(sent['hidden_by'], 'user');
  assert.equal(sent['disabled_by'], 'user');
  const written = done.json() as Record<string, unknown>;
  assert.equal(written['verified'], true);
});

test('an entity file can set entityId to rename; the preview says references are not updated', async () => {
  const { run, ha } = await setup();
  const gets = entityGetsInstall(
    ha,
    ha.results['config/entity_registry/list'] as Record<string, unknown>[]
  );
  applyWrites(ha, gets);
  const file = '{"entityId":"light.kitchen_ceiling"}';
  const preview = await run(['entity', 'light.kitchen', '--file', '-', '--dry-run'], file);
  const plan = preview.json() as Record<string, unknown>;
  assert.equal(plan['operation'], 'update');
  assert.deepEqual(plan['entityId'], {
    new: 'light.kitchen_ceiling',
    references: 'not updated'
  });
  const done = await run(['entity', 'light.kitchen', '--file', '-'], file);
  assert.equal(done.exitCode, 0, done.stderr);
  const sent = sentOf(ha, 'config/entity_registry/update')[0]!;
  assert.equal(sent['entity_id'], 'light.kitchen');
  assert.equal(sent['new_entity_id'], 'light.kitchen_ceiling');
  const written = done.json() as Record<string, unknown>;
  // The output's id is the renamed entity.
  assert.equal(written['id'], 'light.kitchen_ceiling');
  assert.equal(written['verified'], true);
});

test('a rename collision, a cross-domain id and a live-state id fail conflict', async () => {
  const { run, ha } = await setup();
  const list = ha.results['config/entity_registry/list'] as Record<string, unknown>[];
  entityGetsInstall(ha, list);
  const registered = await run(
    ['entity', 'sensor.unused', '--file', '-'],
    '{"entityId":"sensor.hall_temp"}'
  );
  assert.match(registered.stderr, /conflict.*already registered/);
  const live = await run(
    ['entity', 'sensor.hall_temp', '--file', '-'],
    '{"entityId":"sensor.yaml_only"}'
  );
  assert.match(live.stderr, /conflict.*live state/);
  const domain = await run(
    ['entity', 'light.kitchen', '--file', '-'],
    '{"entityId":"sensor.kitchen"}'
  );
  assert.match(domain.stderr, /conflict.*different domain/);
  assert.equal(sentOf(ha, 'config/entity_registry/update').length, 0);
});

// --- device update ---

test('device update sends name_by_user, area, labels and disabled state', async () => {
  const { run, ha } = await setup();
  applyWrites(ha);
  const file = JSON.stringify({
    name: 'Corner plug',
    area: 'living',
    labels: ['energy'],
    disabled: true
  });
  const preview = await run(['device', 'dev-plug', '--file', '-', '--dry-run'], file);
  assert.equal((preview.json() as Record<string, unknown>)['operation'], 'update');
  const done = await run(['device', 'dev-plug', '--file', '-'], file);
  assert.equal(done.exitCode, 0, done.stderr);
  const sent = sentOf(ha, 'config/device_registry/update')[0]!;
  assert.equal(sent['device_id'], 'dev-plug');
  assert.equal(sent['name_by_user'], 'Corner plug');
  assert.equal(sent['area_id'], 'living');
  assert.deepEqual(sent['labels'], ['energy']);
  assert.equal(sent['disabled_by'], 'user');
});

// --- create guard ---

test('a name already used in the registry fails conflict, also under --dry-run', async () => {
  const { run, ha } = await setup();
  const preview = await run(['area', 'kitchen2', '--file', '-', '--dry-run'], '{"name":"kitchen"}');
  assert.equal(preview.exitCode, 1);
  assert.match(preview.stderr, /conflict.*already used by area "kitchen"/);
  const refused = await run(['area', 'kitchen2', '--file', '-'], '{"name":"kitchen"}');
  assert.equal(refused.exitCode, 1);
  assert.equal(sentOf(ha, 'config/area_registry/create').length, 0);
});

// --- noop and if-hash ---

test('a file equal to the live item is a noop that writes nothing', async () => {
  const { run, ha } = await setup();
  const preview = await run(['area', 'kitchen', '--file', '-', '--dry-run'], '{"name":"Kitchen"}');
  const plan = preview.json() as Record<string, unknown>;
  assert.equal(plan['operation'], 'noop');
  const done = await run(['area', 'kitchen', '--file', '-'], '{"name":"Kitchen"}');
  assert.equal(done.exitCode, 0, done.stderr);
  assert.equal(sentOf(ha, 'config/area_registry/update').length, 0);
  const written = done.json() as Record<string, unknown>;
  assert.equal(written['operation'], 'noop');
  assert.equal(written['verified'], true);
  assert.equal(typeof written['hash'], 'string');
});

test('a stale --if-hash fails conflict and writes nothing', async () => {
  const { run, ha } = await setup();
  const stale = await run(['floor', 'ground', '--delete', '--if-hash', '0'.repeat(64)]);
  assert.equal(stale.exitCode, 1);
  assert.match(stale.stderr, /conflict/);
  assert.equal(sentOf(ha, 'config/floor_registry/delete').length, 0);
});

test('a changed live item between preview and write fails conflict', async () => {
  const { run, ha } = await setup();
  const preview = await run(['floor', 'attic', '--file', '-', '--dry-run'], '{"name":"Attic X"}');
  const plan = preview.json() as Record<string, unknown>;
  // Someone changes the record after the preview.
  const floors = ha.results['config/floor_registry/list'] as Record<string, unknown>[];
  ha.results['config/floor_registry/list'] = floors.map((record) =>
    record['floor_id'] === 'attic' ? Object.assign({}, record, { icon: 'mdi:x' }) : record
  );
  const stale = await run(
    ['floor', 'attic', '--file', '-', '--if-hash', plan['hash'] as string],
    '{"name":"Attic X"}'
  );
  assert.equal(stale.exitCode, 1);
  assert.match(stale.stderr, /conflict/);
  assert.equal(sentOf(ha, 'config/floor_registry/update').length, 0);
});

test('a read-back that differs fails ha_error naming the field', async () => {
  const { run, ha } = await setup();
  // The fake does not apply the write: the read-back shows the old name.
  ha.results['config/area_registry/update'] = {};
  const done = await run(['area', 'kitchen', '--file', '-'], '{"name":"Galley"}');
  assert.equal(done.exitCode, 1);
  assert.match(done.stderr, /ha_error.*name/);
  assert.equal(done.stdout, '');
});

test('an admin-guarded write fails with the admin hint', async () => {
  const { run, ha } = await setup();
  ha.failures['config/area_registry/update'] = { code: 'unauthorized', message: 'No admin' };
  const done = await run(['area', 'kitchen', '--file', '-'], '{"name":"Galley"}');
  assert.equal(done.exitCode, 1);
  assert.match(done.stderr, /ha_error.*admin token/);
});

// --- entity delete ---

const orphanRecord = (over: Record<string, unknown>): Record<string, unknown> => ({
  entity_id: 'sensor.orphan',
  id: 'eo',
  name: null,
  icon: null,
  area_id: null,
  labels: [],
  aliases: [],
  hidden_by: null,
  disabled_by: null,
  config_entry_id: null,
  modified_at: 5,
  ...over
});

function entityList(ha: FakeHa, ...extra: Record<string, unknown>[]) {
  const list = [
    ...(ha.results['config/entity_registry/list'] as Record<string, unknown>[]),
    ...extra
  ];
  ha.results['config/entity_registry/list'] = list;
  return entityGetsInstall(ha, list);
}

test('entity delete removes an orphaned entry and previews related items', async () => {
  const { run, ha } = await setup();
  const gets = entityList(
    ha,
    orphanRecord({ config_entry_id: 'c-gone' }),
    // no config entry at all and not disabled: no state means nothing provides it
    orphanRecord({ entity_id: 'sensor.no_entry', id: 'en' })
  );
  ha.results['search/related'] = {
    automation: ['automation.hall_light'],
    config_entry: ['c1'],
    script: []
  };
  const preview = await run(['entity', 'sensor.orphan', '--delete', '--dry-run']);
  assert.equal(preview.exitCode, 0, preview.stderr);
  const noEntry = await run(['entity', 'sensor.no_entry', '--delete', '--dry-run']);
  assert.equal(noEntry.exitCode, 0, noEntry.stderr);
  const plan = preview.json() as Record<string, unknown>;
  assert.equal(plan['operation'], 'delete');
  assert.equal(plan['kind'], 'entity');
  assert.equal(plan['id'], 'sensor.orphan');
  assert.deepEqual(plan['affected'], {
    automation: ['automation.hall_light'],
    integration: ['c1']
  });
  assert.match(plan['hash'] as string, /^[0-9a-f]{64}$/);

  applyWrites(ha, gets);
  const done = await run(['entity', 'sensor.orphan', '--delete']);
  assert.equal(done.exitCode, 0, done.stderr);
  const written = done.json() as Record<string, unknown>;
  assert.equal(written['operation'], 'delete');
  assert.equal(written['verified'], true);
  assert.deepEqual(
    sentOf(ha, 'config/entity_registry/remove').map((s) => s['entity_id']),
    ['sensor.orphan']
  );
  assert.equal(gets.byId['sensor.orphan'], undefined);
});

test('a restored state counts as orphaned even with a loaded config entry', async () => {
  const { run, ha } = await setup();
  const gets = entityList(
    ha,
    orphanRecord({ entity_id: 'light.restored', id: 'er', config_entry_id: 'c1' })
  );
  const states = ha.results['get_states'] as Record<string, unknown>[];
  ha.results['get_states'] = [
    ...states,
    {
      entity_id: 'light.restored',
      state: 'unavailable',
      attributes: { restored: true },
      last_changed: 'x'
    }
  ];
  ha.results['search/related'] = {};
  applyWrites(ha, gets);
  const done = await run(['entity', 'light.restored', '--delete']);
  assert.equal(done.exitCode, 0, done.stderr);
});

test('entity delete refuses a provided entity, a disabled one and an unknown one', async () => {
  const { run, ha } = await setup();
  entityList(
    ha,
    orphanRecord({
      entity_id: 'sensor.disabled',
      id: 'ed',
      disabled_by: 'user',
      config_entry_id: 'c1'
    }),
    orphanRecord({ entity_id: 'sensor.ghost_disabled', id: 'eg', disabled_by: 'user' })
  );
  // light.kitchen has a live, non-restored state
  const live = await run(['entity', 'light.kitchen', '--delete']);
  assert.match(live.stderr, /^conflict:.*still provided/);
  // disabled, no state, but its config entry is loaded
  const disabled = await run(['entity', 'sensor.disabled', '--delete']);
  assert.match(disabled.stderr, /^conflict:.*still provided/);
  // disabled with no config entry: hactl cannot tell whether it is still provided
  const unsure = await run(['entity', 'sensor.ghost_disabled', '--delete']);
  assert.match(unsure.stderr, /^conflict:.*cannot tell/);
  assert.match(unsure.stderr, /hint:.*[Ee]nable it first/);
  const missing = await run(['entity', 'light.ghost', '--delete']);
  assert.match(missing.stderr, /^not_found:/);
  assert.equal(sentOf(ha, 'config/entity_registry/remove').length, 0);
});

test('a revived entity makes an entity delete fail conflict', async () => {
  const { run, ha } = await setup();
  entityList(ha, orphanRecord({ config_entry_id: 'c-gone' }));
  const states = ha.results['get_states'] as Record<string, unknown>[];
  ha.results['get_states'] = [
    ...states,
    { entity_id: 'sensor.orphan', state: 'on', attributes: {}, last_changed: 'x' }
  ];
  const revived = await run(['entity', 'sensor.orphan', '--delete']);
  assert.match(revived.stderr, /^conflict:.*still provided/);
  assert.equal(sentOf(ha, 'config/entity_registry/remove').length, 0);
});

test('an entity still present after remove fails ha_error', async () => {
  const { run, ha } = await setup();
  entityList(ha, orphanRecord({ config_entry_id: 'c-gone' }));
  ha.results['search/related'] = {};
  // The fake acknowledges the remove but the get store keeps the entry.
  const previous = ha.onCommand;
  ha.onCommand = (command) => {
    previous(command);
    if (command === 'config/entity_registry/remove') {
      ha.results[command] = {};
    }
  };
  const done = await run(['entity', 'sensor.orphan', '--delete']);
  assert.equal(done.exitCode, 1);
  assert.match(done.stderr, /ha_error:.*still exists/);
});
