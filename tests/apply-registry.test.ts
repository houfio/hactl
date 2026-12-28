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

  it('sets and clears the sensors of an area, and passes on what HA refuses', async () => {
    const { run, store } = await setup();
    store.pushState('sensor.temp', '20', { device_class: 'temperature' });
    store.pushState('sensor.damp', '50', { device_class: 'humidity' });
    const apply = async (id: string, document: string, ...flags: string[]) =>
      run(['apply', 'area', id, '--file', '-', ...flags], document);
    const both = 'temperatureEntity: sensor.temp\nhumidityEntity: sensor.damp\n';
    assert.equal((await apply('study', `name: Study\n${both}`)).exitCode, 0);
    assert.equal((await apply('kitchen', `name: Kitchen\n${both}`)).exitCode, 0);
    for (const id of ['study', 'kitchen'])
      assert.partialDeepStrictEqual(
        store.areas.find((a) => a['area_id'] === id),
        { temperature_entity_id: 'sensor.temp', humidity_entity_id: 'sensor.damp' }
      );
    assert.partialDeepStrictEqual(JSON.parse((await run(['get', 'area', 'kitchen'])).stdout), {
      temperatureEntity: 'sensor.temp',
      humidityEntity: 'sensor.damp'
    });
    const deletion = await run(['related', 'entity', 'sensor.temp', '--references']);
    assert.partialDeepStrictEqual(JSON.parse(deletion.stdout).references, [
      { kind: 'area', id: 'kitchen', path: 'temperatureEntity' },
      { kind: 'area', id: 'study', path: 'temperatureEntity' }
    ]);
    const unknown = 'name: Kitchen\ntemperatureEntity: sensor.nope\n';
    assert.match((await apply('kitchen', unknown)).stderr, /^not_found: .*sensor\.nope/);
    assert.match(
      (await apply('kitchen', unknown, '--allow-unknown-refs')).stderr,
      /^ha_error: .*does not exist/
    );
    assert.match(
      (await apply('kitchen', 'name: Kitchen\ntemperatureEntity: sensor.damp\n')).stderr,
      /^ha_error: .*is not a temperature sensor/
    );
    const area = store.areas.find((a) => a['area_id'] === 'kitchen')!;
    assert.equal(area['temperature_entity_id'], 'sensor.temp');
    assert.equal((await apply('kitchen', 'name: Kitchen\n')).exitCode, 0);
    assert.equal(area['temperature_entity_id'], undefined);
    assert.equal(area['humidity_entity_id'], undefined);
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
  it('exports a complete document that changes nothing when applied', async () => {
    const { store, run } = await setup();
    store.labels.push({ label_id: 'lights', name: 'Lights' });
    const entity = store.entities.find((e) => e['entity_id'] === 'light.kitchen')!;
    Object.assign(entity, {
      aliases: [null, 'Lamp'],
      hidden_by: 'integration',
      disabled_by: 'user'
    });
    const get = ['get', 'entity', 'light.kitchen', '--config'];
    const args = ['apply', 'entity', 'light.kitchen', '--file', '-'];
    const exported = (await run(get)).stdout;
    assert.deepEqual(JSON.parse(exported), {
      name: null,
      icon: null,
      area: null,
      labels: ['lights'],
      aliases: ['Lamp'],
      hidden: 'integration',
      disabled: true
    });
    assert.equal(JSON.parse((await run(args, exported)).stdout).operation, 'noop');
    const renamed = { ...JSON.parse(exported), name: 'Lamp' };
    assert.equal((await run(args, JSON.stringify(renamed))).exitCode, 0);
    assert.partialDeepStrictEqual(entity, {
      name: 'Lamp',
      hidden_by: 'integration',
      disabled_by: 'user'
    });
  });

  it('clears everything that is left out, but keeps computed names', async () => {
    const { store, run } = await setup();
    const entity = store.entities.find((e) => e['entity_id'] === 'light.kitchen')!;
    Object.assign(entity, {
      aliases: [null, 'Lamp'],
      hidden_by: 'integration',
      disabled_by: 'user'
    });
    const args = ['apply', 'entity', 'light.kitchen', '--file', '-'];
    const preview = await run([...args, '--dry-run'], 'entityId: light.new_id');
    assert.match(preview.stdout, /not updated/);
    assert.equal(entity['disabled_by'], 'user');
    const reset = await run(args, '{}');
    assert.equal(reset.exitCode, 0, reset.stderr);
    assert.equal(entity['disabled_by'], undefined);
    assert.equal(entity['hidden_by'], undefined);
    assert.deepEqual(entity['aliases'], [null]);
  });

  for (const [kind, id, flag, field] of [
    ['entity', 'light.kitchen', 'disabled', 'disabled_by'],
    ['entity', 'light.kitchen', 'hidden', 'hidden_by'],
    ['device', 'dev-kitchen', 'disabled', 'disabled_by']
  ] as const)
    it(`lifts ${flag} set by the integration of a ${kind}, and cannot restore it`, async () => {
      const { store, run, ha } = await setup();
      const records = kind === 'entity' ? store.entities : store.devices;
      const record = records.find((r) => r[kind === 'entity' ? 'entity_id' : 'id'] === id)!;
      const apply = async (document: string, ...flags: string[]) =>
        run(['apply', kind, id, '--file', '-', ...flags], document);
      const operation = async (document: string) =>
        JSON.parse((await apply(document)).stdout).operation;
      /* eslint-disable no-await-in-loop -- One mutable instance. */
      for (const document of [`${flag}: false`, `${flag}: null`, '{}']) {
        record[field] = 'integration';
        assert.match((await apply(document, '--dry-run')).stdout, /integration/);
        assert.equal(await operation(document), 'update');
        assert.equal(record[field] ?? null, null);
        assert.equal(await operation(document), 'noop');
      }
      assert.match((await apply(`${flag}: integration`)).stderr, /^conflict: .*cannot restore/);
      record[field] = 'integration';
      assert.equal(await operation(`${flag}: true`), 'update');
      assert.equal(record[field], 'user');
      assert.match((await apply(`${flag}: device`)).stderr, /^usage_error: .*true, false or integ/);
      // Off because of its owner: only the owner can change that.
      if (flag === 'disabled') {
        record[field] = 'config_entry';
        ha.sent.length = 0;
        assert.equal(await operation('disabled: false\nname: null'), 'noop');
        assert.ok(!ha.sent.some((m) => String(m['type']).endsWith('/update')));
      }
      /* eslint-enable no-await-in-loop */
    });

  it('says when an enabled entity needs a restart', async () => {
    const { store, run } = await setup();
    const entity = store.entities.find((e) => e['entity_id'] === 'sensor.unused')!;
    const entry = store.entries.find((e) => e['entry_id'] === entity['config_entry_id'])!;
    const args = ['apply', 'entity', 'sensor.unused', '--file', '-'];
    assert.ok(!('restartRequired' in JSON.parse((await run(args, '{}')).stdout)));
    entity['disabled_by'] = 'integration';
    entry['supports_unload'] = false;
    assert.equal(JSON.parse((await run(args, '{}')).stdout).restartRequired, true);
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
