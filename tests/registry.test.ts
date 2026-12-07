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

const kitchenEntity = {
  entity_id: 'light.kitchen',
  id: 'e1',
  name: null,
  icon: null,
  area_id: null,
  labels: ['lights'],
  // A null entry is HA's computed-name placeholder inside aliases.
  aliases: [null, 'counter spots'],
  hidden_by: null,
  disabled_by: null,
  modified_at: 10
};

const REGISTRY_COMMAND =
  /^config\/(area|floor|label|entity|device)_registry\/(create|update|delete)$/;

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
    if (op === 'delete') {
      ha.results[command] = {};
      ha.results[listKey] = list.filter((record) => record[idKey] !== message[paramKey]);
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
  ha.results = { ...fixtures, 'config/entity_registry/get': { ...kitchenEntity } };
  const run = (...args: string[]) => hactl(['registry', ...args], { home, keychain, ha });
  return { run, ha };
}

const sentOf = (ha: FakeHa, type: string): Record<string, unknown>[] =>
  ha.sent.filter((message) => message['type'] === type);

// --- usage errors, before any connection ---

test('every command needs exactly one of --dry-run or --approve', async () => {
  const { run, ha } = await setup();
  await Promise.all(
    [
      ['area', 'create', '--name', 'X'],
      ['area', 'create', '--name', 'X', '--dry-run', '--approve', 'a'.repeat(64)],
      ['area', 'delete', 'living', '--approve', 'not-a-hash'],
      ['entity', 'update', 'light.kitchen', '--name', 'X']
    ].map(async (args) => {
      const result = await run(...args);
      assert.equal(result.stdout, '', args.join(' '));
      assert.match(result.stderr, /^usage_error/, args.join(' '));
    })
  );
  assert.deepEqual(ha.urls, []);
});

test('conflicting flag pairs, a missing field flag and bad values fail before connecting', async () => {
  const { run, ha } = await setup();
  const hash = 'a'.repeat(64);
  await Promise.all(
    [
      ['area', 'update', 'kitchen', '--floor', 'ground', '--clear-floor', '--dry-run'],
      ['area', 'update', 'kitchen', '--alias', 'a', '--clear-aliases', '--dry-run'],
      ['area', 'update', 'kitchen', '--dry-run'],
      ['floor', 'update', 'attic', '--level', '1.5', '--dry-run'],
      ['label', 'update', 'night', '--color', 'not-a-color', '--dry-run'],
      ['entity', 'update', 'light.kitchen', '--hide', '--unhide', '--dry-run'],
      ['entity', 'update', 'light.kitchen', '--disable', '--enable', '--dry-run'],
      ['entity', 'update', 'light.kitchen', '--new-id', 'bad-id', '--dry-run'],
      ['entity', 'update', 'light.kitchen', '--new-id', 'light.a', '--automatic-id', '--dry-run'],
      ['entity', 'update', 'not-an-id', '--name', 'X', '--dry-run'],
      ['entity', 'update', 'light.kitchen', '--dry-run'],
      ['device', 'update', 'dev-plug', '--name', 'X', '--clear-name', '--approve', hash],
      ['floor', 'update', 'attic', '--label', 'night', '--dry-run']
    ].map(async (args) => {
      const result = await run(...args);
      assert.equal(result.stdout, '', args.join(' '));
      assert.match(result.stderr, /^usage_error/, args.join(' '));
    })
  );
  assert.deepEqual(ha.urls, []);
});

test('area create needs --name', async () => {
  const { run, ha } = await setup();
  const result = await run('area', 'create', '--dry-run');
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^usage_error/);
  assert.deepEqual(ha.urls, []);
});

test('area and floor create reject --clear-icon', async () => {
  const { run, ha } = await setup();
  const area = await run('area', 'create', '--name', 'Test', '--clear-icon', '--dry-run');
  const floor = await run('floor', 'create', '--name', 'Test', '--clear-icon', '--dry-run');
  for (const result of [area, floor]) {
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^usage_error/);
  }
  assert.deepEqual(ha.urls, []);
});

// --- area / floor / label ---

test('area create previews and writes only the given fields', async () => {
  const { run, ha } = await setup();
  applyWrites(ha);
  const preview = await run(
    'area',
    'create',
    '--name',
    'Bedroom',
    '--floor',
    'ground',
    '--alias',
    'chamber',
    '--label',
    'night',
    '--dry-run'
  );
  assert.equal(preview.exitCode, 0, preview.stderr);
  const plan = preview.json() as Record<string, unknown>;
  assert.equal(plan['operation'], 'create');
  assert.equal(plan['kind'], 'area');
  assert.equal(plan['before'], undefined);
  assert.deepEqual(plan['after'], {
    name: 'Bedroom',
    floorId: 'ground',
    aliases: ['chamber'],
    labels: ['night']
  });
  assert.equal(typeof plan['hash'], 'string');
  const done = await run(
    'area',
    'create',
    '--name',
    'Bedroom',
    '--floor',
    'ground',
    '--alias',
    'chamber',
    '--label',
    'night',
    '--approve',
    plan['hash'] as string
  );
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
  assert.equal(written['id'], 'new_area');
  assert.equal(written['verified'], true);
});

test('area update sends clears as null or empty lists and replaces lists', async () => {
  const { run, ha } = await setup();
  applyWrites(ha);
  // Give living a label so --clear-labels actually changes it.
  const areas = ha.results['config/area_registry/list'] as Record<string, unknown>[];
  ha.results['config/area_registry/list'] = areas.map((record) =>
    record['area_id'] === 'living' ? Object.assign({}, record, { labels: ['night'] }) : record
  );
  const preview = await run(
    'area',
    'update',
    'living',
    '--clear-floor',
    '--icon',
    'mdi:sofa',
    '--alias',
    'parlor',
    '--alias',
    'lounge',
    '--clear-labels',
    '--dry-run'
  );
  const plan = preview.json() as Record<string, unknown>;
  assert.deepEqual(plan['after'], {
    id: 'living',
    name: 'Living room',
    icon: 'mdi:sofa',
    aliases: ['parlor', 'lounge'],
    labels: []
  });
  const done = await run(
    'area',
    'update',
    'living',
    '--clear-floor',
    '--icon',
    'mdi:sofa',
    '--alias',
    'parlor',
    '--alias',
    'lounge',
    '--clear-labels',
    '--approve',
    plan['hash'] as string
  );
  assert.equal(done.exitCode, 0, done.stderr);
  const sent = sentOf(ha, 'config/area_registry/update')[0]!;
  assert.equal(sent['area_id'], 'living');
  assert.equal(sent['floor_id'], null);
  assert.equal(sent['icon'], 'mdi:sofa');
  assert.deepEqual(sent['aliases'], ['parlor', 'lounge']);
  assert.deepEqual(sent['labels'], []);
});

test('area delete lists the cleared entities and devices and confirms removal', async () => {
  const { run, ha } = await setup();
  applyWrites(ha);
  const preview = await run('area', 'delete', 'kitchen', '--dry-run');
  const plan = preview.json() as Record<string, unknown>;
  assert.equal(plan['operation'], 'delete');
  assert.deepEqual(plan['affected'], { device: ['dev-kitchen'], entity: [] });
  const done = await run('area', 'delete', 'kitchen', '--approve', plan['hash'] as string);
  assert.equal(done.exitCode, 0, done.stderr);
  const written = done.json() as Record<string, unknown>;
  assert.equal(written['after'], undefined, 'a deleted record has no after state');
  assert.equal(written['verified'], true);
  assert.equal(sentOf(ha, 'config/area_registry/delete')[0]!['area_id'], 'kitchen');
});

test('a delete that leaves the record behind reports it', async () => {
  const { run, ha } = await setup();
  const preview = await run('floor', 'delete', 'attic', '--dry-run');
  const hash = (preview.json() as Record<string, unknown>)['hash'] as string;
  ha.results['config/floor_registry/delete'] = {};
  const done = await run('floor', 'delete', 'attic', '--approve', hash);
  assert.equal(done.exitCode, 1);
  assert.match(done.stderr, /ha_error.*still exists/);
});

test('floor create and update handle level, icon and aliases', async () => {
  const { run, ha } = await setup();
  applyWrites(ha);
  const created = await run('floor', 'create', '--name', 'Cellar', '--level', '-1', '--dry-run');
  const createdPlan = created.json() as Record<string, unknown>;
  assert.deepEqual(createdPlan['after'], { name: 'Cellar', level: -1, aliases: [] });
  const preview = await run(
    'floor',
    'update',
    'attic',
    '--clear-level',
    '--clear-icon',
    '--clear-aliases',
    '--dry-run'
  );
  const plan = preview.json() as Record<string, unknown>;
  assert.deepEqual(plan['after'], { id: 'attic', name: 'Attic', aliases: [] });
  const done = await run(
    'floor',
    'update',
    'attic',
    '--clear-level',
    '--clear-icon',
    '--clear-aliases',
    '--approve',
    plan['hash'] as string
  );
  assert.equal(done.exitCode, 0, done.stderr);
  const sent = sentOf(ha, 'config/floor_registry/update')[0]!;
  // attic's level is already null, so the clear is a no-op that is not sent.
  assert.equal('level' in sent, false);
  assert.equal(sent['icon'], null);
  assert.deepEqual(sent['aliases'], []);
  // ground has level 0: clearing it sends null.
  const ground = await run('floor', 'update', 'ground', '--clear-level', '--dry-run');
  const groundPlan = ground.json() as Record<string, unknown>;
  const cleared = await run(
    'floor',
    'update',
    'ground',
    '--clear-level',
    '--approve',
    groundPlan['hash'] as string
  );
  assert.equal(cleared.exitCode, 0, cleared.stderr);
  assert.equal(sentOf(ha, 'config/floor_registry/update')[1]!['level'], null);
});

test('label create, update and delete cover color, description and label removal', async () => {
  const { run, ha } = await setup();
  applyWrites(ha);
  const created = await run(
    'label',
    'create',
    '--name',
    'Holiday',
    '--color',
    '#336699',
    '--icon',
    'mdi:tag',
    '--dry-run'
  );
  const createdPlan = created.json() as Record<string, unknown>;
  assert.deepEqual(createdPlan['after'], {
    name: 'Holiday',
    color: '#336699',
    icon: 'mdi:tag'
  });
  const updated = await run(
    'label',
    'update',
    'night',
    '--clear-color',
    '--clear-description',
    '--dry-run'
  );
  const plan = updated.json() as Record<string, unknown>;
  const done = await run(
    'label',
    'update',
    'night',
    '--clear-color',
    '--clear-description',
    '--approve',
    plan['hash'] as string
  );
  assert.equal(done.exitCode, 0, done.stderr);
  const sent = sentOf(ha, 'config/label_registry/update')[0]!;
  assert.equal(sent['color'], null);
  assert.equal(sent['description'], null);
  const preview = await run('label', 'delete', 'night', '--dry-run');
  const del = preview.json() as Record<string, unknown>;
  assert.deepEqual(del['affected'], { area: [], device: [], entity: [] });
});

test('an unknown target fails not_found', async () => {
  const { run, ha } = await setup();
  entityGetsInstall(ha, ha.results['config/entity_registry/list'] as Record<string, unknown>[]);
  await Promise.all(
    [
      ['area', 'update', 'nowhere', '--name', 'X', '--dry-run'],
      ['area', 'delete', 'nowhere', '--dry-run'],
      ['entity', 'update', 'light.missing', '--name', 'X', '--dry-run'],
      ['device', 'update', 'dev-missing', '--name', 'X', '--dry-run']
    ].map(async (args) => {
      const result = await run(...args);
      assert.equal(result.exitCode, 1, args.join(' '));
      assert.match(result.stderr, /not_found.*"(nowhere|light\.missing|dev-missing)"/);
    })
  );
  assert.equal(sentOf(ha, 'config/area_registry/update').length, 0);
});

// --- references ---

test('an unknown floor or label is refused by name, before any write', async () => {
  const { run, ha } = await setup();
  const floor = await run('area', 'update', 'kitchen', '--floor', 'space', '--dry-run');
  assert.equal(floor.exitCode, 1);
  assert.match(floor.stderr, /not_found.*floor "space"/);
  const label = await run('area', 'update', 'kitchen', '--label', 'odd', '--dry-run');
  assert.equal(label.exitCode, 1);
  assert.match(label.stderr, /not_found.*label "odd"/);
  const entity = await run('entity', 'update', 'light.kitchen', '--area', 'space', '--dry-run');
  assert.equal(entity.exitCode, 1);
  assert.match(entity.stderr, /not_found.*area "space"/);
  const device = await run('device', 'update', 'dev-plug', '--label', 'odd', '--dry-run');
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

// --- entity updates ---

test('entity update sends every field and reads back by registry id', async () => {
  const { run, ha } = await setup();
  applyWrites(ha);
  const preview = await run(
    'entity',
    'update',
    'light.kitchen',
    '--name',
    'Ceiling spots',
    '--icon',
    'mdi:ceiling-light',
    '--area',
    'kitchen',
    '--label',
    'night',
    '--alias',
    'spots',
    '--hide',
    '--disable',
    '--dry-run'
  );
  const plan = preview.json() as Record<string, unknown>;
  assert.equal(plan['changed'], true);
  assert.deepEqual(plan['after'], {
    id: 'light.kitchen',
    name: 'Ceiling spots',
    icon: 'mdi:ceiling-light',
    areaId: 'kitchen',
    labels: ['night'],
    aliases: ['spots'],
    hidden: true,
    disabled: true
  });
  const done = await run(
    'entity',
    'update',
    'light.kitchen',
    '--name',
    'Ceiling spots',
    '--icon',
    'mdi:ceiling-light',
    '--area',
    'kitchen',
    '--label',
    'night',
    '--alias',
    'spots',
    '--hide',
    '--disable',
    '--approve',
    plan['hash'] as string
  );
  assert.equal(done.exitCode, 0, done.stderr);
  const sent = sentOf(ha, 'config/entity_registry/update')[0]!;
  assert.equal(sent['entity_id'], 'light.kitchen');
  assert.equal(sent['name'], 'Ceiling spots');
  assert.equal(sent['area_id'], 'kitchen');
  assert.deepEqual(sent['labels'], ['night']);
  assert.deepEqual(sent['aliases'], ['spots']);
  assert.equal(sent['hidden_by'], 'user');
  assert.equal(sent['disabled_by'], 'user');
});

test('entity rename previews the new ID and updates by registry id', async () => {
  const { run, ha } = await setup();
  applyWrites(ha);
  const preview = await run(
    'entity',
    'update',
    'light.kitchen',
    '--new-id',
    'light.kitchen_ceiling',
    '--dry-run'
  );
  const plan = preview.json() as Record<string, unknown>;
  assert.deepEqual(plan['entityId'], { new: 'light.kitchen_ceiling', referencesNotUpdated: true });
  assert.equal((plan['after'] as Record<string, unknown>)['id'], 'light.kitchen_ceiling');
  const done = await run(
    'entity',
    'update',
    'light.kitchen',
    '--new-id',
    'light.kitchen_ceiling',
    '--approve',
    plan['hash'] as string
  );
  assert.equal(done.exitCode, 0, done.stderr);
  const sent = sentOf(ha, 'config/entity_registry/update')[0]!;
  assert.equal(sent['entity_id'], 'light.kitchen');
  assert.equal(sent['new_entity_id'], 'light.kitchen_ceiling');
  assert.equal(
    sentOf(ha, 'config/entity_registry/get').length >= 2,
    true,
    'the read-back must find the renamed entity'
  );
  const written = done.json() as Record<string, unknown>;
  assert.equal((written['after'] as Record<string, unknown>)['id'], 'light.kitchen_ceiling');
  assert.equal(written['verified'], true);
});

test('entity update passes through require_restart and reload_delay', async () => {
  const { run, ha } = await setup();
  const gets = entityGets({
    'sensor.unused': {
      entity_id: 'sensor.unused',
      id: 'e4',
      name: null,
      icon: null,
      area_id: null,
      labels: [],
      aliases: [],
      hidden_by: null,
      disabled_by: 'integration',
      modified_at: 0
    }
  });
  applyWrites(ha, gets);
  const apply = ha.onCommand;
  ha.onCommand = (command) => {
    apply(command);
    if (command === 'config/entity_registry/update') {
      ha.results['config/entity_registry/update'] = {
        entity_entry: {},
        require_restart: true,
        reload_delay: 3
      };
    }
  };
  const preview = await run('entity', 'update', 'sensor.unused', '--enable', '--dry-run');
  const plan = preview.json() as Record<string, unknown>;
  const done = await run(
    'entity',
    'update',
    'sensor.unused',
    '--enable',
    '--approve',
    plan['hash'] as string
  );
  assert.equal(done.exitCode, 0, done.stderr);
  const written = done.json() as Record<string, unknown>;
  assert.equal(written['requireRestart'], true);
  assert.equal(written['reloadDelay'], 3);
});

test('a collision, a cross-domain ID and a live-state ID give no hash and conflict on approve', async () => {
  const { run, ha } = await setup();
  const list = ha.results['config/entity_registry/list'] as Record<string, unknown>[];
  entityGetsInstall(ha, list);
  const registry = await run(
    'entity',
    'update',
    'sensor.unused',
    '--new-id',
    'sensor.hall_temp',
    '--dry-run'
  );
  assert.equal((registry.json() as Record<string, unknown>)['hash'], undefined);
  assert.match(
    JSON.stringify((registry.json() as Record<string, unknown>)['entityId']),
    /already registered/
  );
  const live = await run(
    'entity',
    'update',
    'sensor.hall_temp',
    '--new-id',
    'sensor.yaml_only',
    '--dry-run'
  );
  assert.match(JSON.stringify((live.json() as Record<string, unknown>)['entityId']), /live state/);
  const domain = await run(
    'entity',
    'update',
    'light.kitchen',
    '--new-id',
    'sensor.kitchen',
    '--dry-run'
  );
  assert.match(
    JSON.stringify((domain.json() as Record<string, unknown>)['entityId']),
    /different domain/
  );
  const refused = await run(
    'entity',
    'update',
    'sensor.unused',
    '--new-id',
    'sensor.hall_temp',
    '--approve',
    'a'.repeat(64)
  );
  assert.equal(refused.exitCode, 1);
  assert.match(refused.stderr, /conflict.*already registered/);
  assert.equal(sentOf(ha, 'config/entity_registry/update').length, 0);
});

test('automatic-id asks HA for the pending name and area', async () => {
  const { run, ha } = await setup();
  applyWrites(ha);
  ha.results['config/entity_registry/get_automatic_entity_ids'] = {
    'light.kitchen': 'light.ceiling_spots'
  };
  const preview = await run(
    'entity',
    'update',
    'light.kitchen',
    '--name',
    'Ceiling spots',
    '--area',
    'kitchen',
    '--automatic-id',
    '--dry-run'
  );
  assert.equal(preview.exitCode, 0, preview.stderr);
  const sent = sentOf(ha, 'config/entity_registry/get_automatic_entity_ids')[0]!;
  assert.deepEqual(sent['entity_ids'], ['light.kitchen']);
  assert.deepEqual(sent['overrides'], {
    'light.kitchen': { name: 'Ceiling spots', area_id: 'kitchen' }
  });
  const plan = preview.json() as Record<string, unknown>;
  assert.deepEqual(plan['entityId'], {
    new: 'light.ceiling_spots',
    referencesNotUpdated: true
  });
  assert.equal(typeof plan['hash'], 'string');
  const done = await run(
    'entity',
    'update',
    'light.kitchen',
    '--name',
    'Ceiling spots',
    '--area',
    'kitchen',
    '--automatic-id',
    '--approve',
    plan['hash'] as string
  );
  assert.equal(done.exitCode, 0, done.stderr);
  const update = sentOf(ha, 'config/entity_registry/update')[0]!;
  assert.equal(update['new_entity_id'], 'light.ceiling_spots');
});

test('an unavailable automatic-id reports it and gives no hash', async () => {
  const { run, ha } = await setup();
  ha.results['config/entity_registry/get_automatic_entity_ids'] = { 'light.kitchen': null };
  const none = await run('entity', 'update', 'light.kitchen', '--automatic-id', '--dry-run');
  const plan = none.json() as Record<string, unknown>;
  assert.deepEqual(plan['unavailable'], ['automaticId']);
  assert.equal(plan['hash'], undefined);
  ha.failures['config/entity_registry/get_automatic_entity_ids'] = {
    code: 'unknown_command',
    message: 'Unknown command.'
  };
  const unknown = await run('entity', 'update', 'light.kitchen', '--automatic-id', '--dry-run');
  assert.deepEqual((unknown.json() as Record<string, unknown>)['unavailable'], ['automaticId']);
  const refused = await run(
    'entity',
    'update',
    'light.kitchen',
    '--automatic-id',
    '--approve',
    'a'.repeat(64)
  );
  assert.equal(refused.exitCode, 1);
  assert.match(refused.stderr, /ha_error.*automaticId could not be read/);
  assert.equal(sentOf(ha, 'config/entity_registry/update').length, 0);
});

// --- device update ---

test('device update sends name_by_user, area, labels and disabled state', async () => {
  const { run, ha } = await setup();
  applyWrites(ha);
  const preview = await run(
    'device',
    'update',
    'dev-plug',
    '--name',
    'Corner plug',
    '--area',
    'living',
    '--label',
    'energy',
    '--disable',
    '--dry-run'
  );
  const plan = preview.json() as Record<string, unknown>;
  assert.deepEqual(plan['after'], {
    id: 'dev-plug',
    name: 'Corner plug',
    areaId: 'living',
    labels: ['energy'],
    disabled: true
  });
  const done = await run(
    'device',
    'update',
    'dev-plug',
    '--name',
    'Corner plug',
    '--area',
    'living',
    '--label',
    'energy',
    '--disable',
    '--approve',
    plan['hash'] as string
  );
  assert.equal(done.exitCode, 0, done.stderr);
  const sent = sentOf(ha, 'config/device_registry/update')[0]!;
  assert.equal(sent['device_id'], 'dev-plug');
  assert.equal(sent['name_by_user'], 'Corner plug');
  assert.equal(sent['area_id'], 'living');
  assert.deepEqual(sent['labels'], ['energy']);
  assert.equal(sent['disabled_by'], 'user');
});

// --- guards ---

test('a name already used in the registry gives no hash and conflicts on approve', async () => {
  const { run, ha } = await setup();
  const preview = await run('area', 'create', '--name', 'kitchen', '--dry-run');
  const plan = preview.json() as Record<string, unknown>;
  assert.match(String(plan['problem']), /already used by area "kitchen"/);
  assert.equal(plan['hash'], undefined);
  const refused = await run('area', 'create', '--name', 'kitchen', '--approve', 'a'.repeat(64));
  assert.equal(refused.exitCode, 1);
  assert.match(refused.stderr, /conflict.*already used/);
  assert.equal(sentOf(ha, 'config/area_registry/create').length, 0);
});

test('a no-op previews changed:false and approves without writing', async () => {
  const { run, ha } = await setup();
  const preview = await run('area', 'update', 'kitchen', '--name', 'Kitchen', '--dry-run');
  const plan = preview.json() as Record<string, unknown>;
  assert.equal(plan['changed'], false);
  assert.equal(typeof plan['hash'], 'string');
  const done = await run(
    'area',
    'update',
    'kitchen',
    '--name',
    'Kitchen',
    '--approve',
    plan['hash'] as string
  );
  assert.equal(done.exitCode, 0, done.stderr);
  assert.equal(sentOf(ha, 'config/area_registry/update').length, 0);
  const written = done.json() as Record<string, unknown>;
  assert.deepEqual(written['before'], written['after']);
  assert.equal(written['verified'], true);
});

test('an affected record assigned after a delete preview makes the hash stale', async () => {
  const { run, ha } = await setup();
  const preview = await run('floor', 'delete', 'ground', '--dry-run');
  const plan = preview.json() as Record<string, unknown>;
  assert.deepEqual(plan['affected'], { area: ['hall', 'living'] });
  // Someone assigns another area to the floor after the preview.
  const areas = ha.results['config/area_registry/list'] as Record<string, unknown>[];
  ha.results['config/area_registry/list'] = [
    ...areas,
    { area_id: 'guest', name: 'Guest', floor_id: 'ground', aliases: [], labels: [], modified_at: 5 }
  ];
  const stale = await run('floor', 'delete', 'ground', '--approve', plan['hash'] as string);
  assert.equal(stale.exitCode, 1);
  assert.match(stale.stderr, /conflict/);
  assert.equal(sentOf(ha, 'config/floor_registry/delete').length, 0);
});

test('a changed affected record makes a label-delete hash stale', async () => {
  const { run, ha } = await setup();
  const entities = ha.results['config/entity_registry/list'] as Record<string, unknown>[];
  ha.results['config/entity_registry/list'] = entities.map((record) =>
    record['entity_id'] === 'light.kitchen'
      ? Object.assign({}, record, { labels: [...(record['labels'] as string[]), 'night'] })
      : record
  );
  const preview = await run('label', 'delete', 'night', '--dry-run');
  const plan = preview.json() as Record<string, unknown>;
  assert.deepEqual(plan['affected'], {
    area: [],
    device: [],
    entity: ['light.kitchen']
  });
  const current = ha.results['config/entity_registry/list'] as Record<string, unknown>[];
  ha.results['config/entity_registry/list'] = current.map((record) =>
    record['entity_id'] === 'light.kitchen'
      ? Object.assign({}, record, { modified_at: 77 })
      : record
  );
  const stale = await run('label', 'delete', 'night', '--approve', plan['hash'] as string);
  assert.equal(stale.exitCode, 1);
  assert.match(stale.stderr, /conflict/);
  assert.equal(sentOf(ha, 'config/label_registry/delete').length, 0);
});

test('a read-back that differs fails ha_error naming the field', async () => {
  const { run, ha } = await setup();
  // The fake does not apply the write: the read-back shows the old name.
  ha.results['config/area_registry/update'] = {};
  const preview = await run('area', 'update', 'kitchen', '--name', 'Galley', '--dry-run');
  const plan = preview.json() as Record<string, unknown>;
  const done = await run(
    'area',
    'update',
    'kitchen',
    '--name',
    'Galley',
    '--approve',
    plan['hash'] as string
  );
  assert.equal(done.exitCode, 1);
  assert.match(done.stderr, /ha_error.*name/);
  assert.equal(done.stdout, '');
});

test('an admin-guarded write fails with the admin hint', async () => {
  const { run, ha } = await setup();
  applyWrites(ha);
  ha.failures['config/area_registry/update'] = { code: 'unauthorized', message: 'No admin' };
  const preview = await run('area', 'update', 'kitchen', '--name', 'Galley', '--dry-run');
  const plan = preview.json() as Record<string, unknown>;
  const done = await run(
    'area',
    'update',
    'kitchen',
    '--name',
    'Galley',
    '--approve',
    plan['hash'] as string
  );
  assert.equal(done.exitCode, 1);
  assert.match(done.stderr, /ha_error.*admin token/);
});
