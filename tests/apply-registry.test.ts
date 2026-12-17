import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setup } from './helpers.ts';

describe('apply areas, floors and labels', () => {
  it('compares area aliases as a set even when HA changes order', async () => {
    const { store, run } = await setup();
    store.areas.push({ area_id: 'study', name: 'Study', aliases: ['Workspace', 'Office'] });
    const result = await run(
      ['apply', 'area', 'study', '--file', '-', '--dry-run'],
      'name: Study\naliases: [Office, Workspace]'
    );
    assert.equal(JSON.parse(result.stdout).operation, 'noop');
  });
  it('renames an area without replacing its identity', async () => {
    const { run, store } = await setup();
    const result = await run(
      ['apply', 'area', 'kitchen', '--file', '-'],
      'name: Kitchen and dining\n'
    );
    assert.partialDeepStrictEqual(JSON.parse(result.stdout), {
      operation: 'update',
      verified: true
    });
    const area = store.areas.find((a) => a['area_id'] === 'kitchen');
    assert.partialDeepStrictEqual(area, { name: 'Kitchen and dining' });
    assert.ok(Object.keys(area!).includes('area_id'));
  });

  it('creates a floor and prints the id HA assigned', async () => {
    const { run, store } = await setup();
    const result = await run(['apply', 'floor', 'basement', '--file', '-'], 'name: Basement\n');
    const body = JSON.parse(result.stdout);
    assert.partialDeepStrictEqual(body, { operation: 'create', kind: 'floor', verified: true });
    assert.equal(
      store.floors.some((f) => f['floor_id'] === body.id && f['name'] === 'Basement'),
      true
    );
  });

  it('requires name and clears both null and omitted fields', async () => {
    const { run, store } = await setup();
    store.areas.push({ area_id: 'study', name: 'Study', floor_id: 'upstairs', icon: 'mdi:book' });
    const args = ['apply', 'area', 'study', '--file', '-'];
    assert.match((await run(args, 'icon: null')).stderr, /usage_error: .*name/);
    const result = await run(args, 'name: Study\nicon: null\n');
    assert.partialDeepStrictEqual(JSON.parse(result.stdout), { operation: 'update' });
    const area = store.areas.find((a) => a['area_id'] === 'study')!;
    assert.equal(area['name'], 'Study');
    assert.equal(area['icon'], undefined);
    assert.equal(area['floor_id'], undefined);
  });

  it('deletes a label', async () => {
    const { run, store } = await setup();
    const result = await run(['delete', 'label', 'night']);
    assert.partialDeepStrictEqual(JSON.parse(result.stdout), { operation: 'delete' });
    assert.equal(
      store.labels.some((l) => l['label_id'] === 'night'),
      false
    );
  });
});

describe('apply entity and device metadata', () => {
  it('preserves HA restrictions and computed names, but clears user overrides', async () => {
    const { store, run } = await setup();
    const entity = store.entities.find((e) => e['entity_id'] === 'light.kitchen')!;
    Object.assign(entity, {
      aliases: [null, 'Lamp'],
      hidden_by: 'integration',
      disabled_by: 'user'
    });
    const get = ['get', 'entity', 'light.kitchen', '--config'];
    const args = ['apply', 'entity', 'light.kitchen', '--file', '-'];
    assert.deepEqual(JSON.parse((await run(get)).stdout), {
      labels: ['lights'],
      aliases: ['Lamp'],
      disabled: true
    });
    assert.match((await run(args, 'hidden: true')).stderr, /conflict/);
    const preview = await run([...args, '--dry-run'], 'entityId: light.new_id');
    assert.match(preview.stdout, /not updated/);
    assert.match(preview.stdout, /disabled/);
    assert.equal(entity['disabled_by'], 'user');
    const reset = await run(args, '{}');
    assert.equal(reset.exitCode, 0, reset.stderr);
    assert.equal(entity['disabled_by'], undefined);
    assert.equal(entity['hidden_by'], 'integration');
    assert.deepEqual(entity['aliases'], [null]);
    assert.deepEqual(JSON.parse((await run(get)).stdout), { aliases: [], labels: [] });
  });
  it('moves an entity to another area', async () => {
    const { run, store } = await setup();
    const result = await run(['apply', 'entity', 'light.kitchen', '--file', '-'], 'area: hall\n');
    assert.partialDeepStrictEqual(JSON.parse(result.stdout), { operation: 'update' });
    assert.equal(
      store.entities.find((e) => e['entity_id'] === 'light.kitchen')?.['area_id'],
      'hall'
    );
  });

  it('renames an entity via entityId and reports the new id', async () => {
    const { run, store } = await setup();
    const result = await run(
      ['apply', 'entity', 'light.kitchen', '--file', '-'],
      'entityId: light.kitchen_ceiling\n'
    );
    const body = JSON.parse(result.stdout);
    assert.partialDeepStrictEqual(body, { operation: 'update', id: 'light.kitchen_ceiling' });
    assert.ok(store.entities.find((e) => e['entity_id'] === 'light.kitchen_ceiling'));
  });

  it('fails with not_found for an unknown entity', async () => {
    const { run } = await setup();
    const result = await run(['apply', 'entity', 'light.nope', '--file', '-'], 'area: hall\n');
    assert.ok(result.stderr.includes('not_found'), result.stderr);
  });

  it('deletes an orphaned entity but refuses a provided one', async () => {
    const { run, store } = await setup();
    store.entities.push({
      entity_id: 'sensor.orphan',
      id: 'e-orphan',
      platform: 'mqtt',
      unique_id: 'o1',
      config_entry_id: 'missing-entry'
    });
    const orphan = await run(['delete', 'entity', 'sensor.orphan']);
    assert.partialDeepStrictEqual(JSON.parse(orphan.stdout), { operation: 'delete' });
    assert.equal(
      store.entities.some((e) => e['entity_id'] === 'sensor.orphan'),
      false
    );
    const provided = await run(['delete', 'entity', 'light.kitchen']);
    assert.ok(provided.stderr.includes('conflict'), provided.stderr);
    assert.equal(
      store.entities.some((e) => e['entity_id'] === 'light.kitchen'),
      true
    );
  });

  it('updates device metadata', async () => {
    const { run, store } = await setup();
    const result = await run(
      ['apply', 'device', 'dev-kitchen', '--file', '-'],
      'area: hall\nname: Kitchen hub\n'
    );
    assert.partialDeepStrictEqual(JSON.parse(result.stdout), { operation: 'update' });
    assert.partialDeepStrictEqual(
      store.devices.find((d) => d['id'] === 'dev-kitchen'),
      {
        area_id: 'hall'
      }
    );
  });
});

describe('delete integration', () => {
  it('previews a removal listing affected entities and devices', async () => {
    const { run } = await setup();
    const result = await run(['delete', 'integration', 'c1', '--dry-run']);
    const body = JSON.parse(result.stdout) as Record<string, unknown>;
    assert.partialDeepStrictEqual(body, { operation: 'delete', kind: 'integration', id: 'c1' });
    assert.deepEqual(body['diff'], {
      entities: { removed: ['light.kitchen'] },
      devices: { removed: ['dev-kitchen'], unlinked: [] }
    });
    assert.ok(body['entry']);
  });

  it('deletes the entry and reports restartRequired', async () => {
    const { run, store } = await setup();
    const result = await run(['delete', 'integration', 'c1']);
    const body = JSON.parse(result.stdout);
    assert.partialDeepStrictEqual(body, { operation: 'delete', verified: true });
    assert.equal(body['restartRequired'], false);
    assert.equal('requireRestart' in body, false);
    assert.equal(
      store.entries.some((e) => e['entry_id'] === 'c1'),
      false
    );
  });

  it('preserves a positive restart requirement', async () => {
    const { run, fetch, store } = await setup();
    fetch.respond = ({ url, init }) => {
      const result = store.http(url, init);
      assert.ok(result);
      return init?.method === 'DELETE' ? Response.json({ require_restart: true }) : result;
    };
    assert.equal(
      JSON.parse((await run(['delete', 'integration', 'c1'])).stdout).restartRequired,
      true
    );
  });

  it('reports a lost reply without repeating the removal', async () => {
    const { run, fetch, store } = await setup();
    fetch.respond = ({ url, init }) => {
      store.http(url, init);
      throw new TypeError('fetch failed');
    };
    const result = await run(['delete', 'integration', 'c1']);
    assert.match(result.stderr, /^ha_error: .*outcome is unknown/);
    assert.equal(result.stdout, '');
    assert.equal(fetch.requests.filter((r) => r.init?.method === 'DELETE').length, 1);
  });

  it('fails with not_found for an unknown entry', async () => {
    const { run } = await setup();
    const result = await run(['delete', 'integration', 'nope']);
    assert.ok(result.stderr.includes('not_found'), result.stderr);
  });
});
