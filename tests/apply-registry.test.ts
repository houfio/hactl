import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setup } from './helpers.ts';

describe('apply areas, floors and labels', () => {
  it('renames an area and nothing else changes', async () => {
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

  it('clears a field with null and keeps omitted fields', async () => {
    const { run, store } = await setup();
    store.areas.push({ area_id: 'study', name: 'Study', floor_id: 'upstairs', icon: 'mdi:book' });
    const result = await run(
      ['apply', 'area', 'study', '--file', '-'],
      'icon: null\nfloor: ground\n'
    );
    assert.partialDeepStrictEqual(JSON.parse(result.stdout), { operation: 'update' });
    const area = store.areas.find((a) => a['area_id'] === 'study')!;
    assert.equal(area['name'], 'Study');
    assert.equal(area['icon'], undefined);
    assert.equal(area['floor_id'], 'ground');
  });

  it('deletes a label', async () => {
    const { run, store } = await setup();
    const result = await run(['apply', 'label', 'night', '--delete']);
    assert.partialDeepStrictEqual(JSON.parse(result.stdout), { operation: 'delete' });
    assert.equal(
      store.labels.some((l) => l['label_id'] === 'night'),
      false
    );
  });
});

describe('apply entity and device metadata', () => {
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
    const orphan = await run(['apply', 'entity', 'sensor.orphan', '--delete']);
    assert.partialDeepStrictEqual(JSON.parse(orphan.stdout), { operation: 'delete' });
    assert.equal(
      store.entities.some((e) => e['entity_id'] === 'sensor.orphan'),
      false
    );
    const provided = await run(['apply', 'entity', 'light.kitchen', '--delete']);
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

describe('apply integration', () => {
  it('previews a removal listing affected entities and devices', async () => {
    const { run } = await setup();
    const result = await run(['apply', 'integration', 'c1', '--delete', '--dry-run']);
    const body = JSON.parse(result.stdout) as Record<string, unknown>;
    assert.partialDeepStrictEqual(body, { operation: 'delete', kind: 'integration', id: 'c1' });
    assert.ok(body['diff']);
    assert.ok(body['entry']);
  });

  it('deletes the entry and reports requireRestart', async () => {
    const { run, store } = await setup();
    const result = await run(['apply', 'integration', 'c1', '--delete']);
    const body = JSON.parse(result.stdout);
    assert.partialDeepStrictEqual(body, { operation: 'delete', verified: true });
    assert.equal(body['requireRestart'], false);
    assert.equal(
      store.entries.some((e) => e['entry_id'] === 'c1'),
      false
    );
  });

  it('fails with not_found for an unknown entry', async () => {
    const { run } = await setup();
    const result = await run(['apply', 'integration', 'nope', '--delete']);
    assert.ok(result.stderr.includes('not_found'), result.stderr);
  });
});
