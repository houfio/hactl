import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { configHash } from '../../src/apply/store.ts';
import { tempDir } from '../temp-dir.ts';
import { setup, tree } from './helpers.ts';

async function inventory() {
  const env = await setup();
  const { ha, store } = env;
  ha.results['config_entries/get'] = [
    {
      entry_id: '01Meter',
      domain: 'utility_meter',
      title: 'Power',
      state: 'loaded',
      supports_options: true
    },
    { entry_id: 'Missing', domain: 'group', state: 'setup_error', supports_options: false }
  ];
  ha.results['manifest/list'] = [
    { domain: 'template', integration_type: 'helper' },
    { domain: 'utility_meter', integration_type: 'helper' },
    { domain: 'mqtt' }
  ];
  ha.results['entity/source'] = {
    'sensor.cost': { domain: 'template' },
    'sensor.stale': { domain: 'template' },
    'sensor.hall_temp': { domain: 'mqtt' }
  };
  store.entities.push(
    { id: 'r1', entity_id: 'sensor.peak', config_entry_id: '01Meter', platform: 'utility_meter' },
    { id: 'r2', entity_id: 'select.tariff', config_entry_id: '01Meter', platform: 'utility_meter' },
    { id: 'r3', entity_id: 'sensor.off_peak', config_entry_id: '01Meter', disabled_by: 'user' },
    { id: 'r4', entity_id: 'sensor.other', config_entry_id: 'nonhelper', platform: 'template' }
  );
  for (const id of ['sensor.peak', 'sensor.cost', 'sensor.other']) store.pushState(id, '4');
  store.pushState('sensor.stale', 'unavailable', { restored: true });
  return env;
}

test('native helper ownership wins over platform and state, even when disabled or unloaded', async () => {
  const { ha, run, fetch } = await inventory();
  const calls: string[] = [];
  ha.onCommand = (command) => calls.push(command);
  const list = await run(['get', 'helper']);
  assert.equal(list.stderr, '');
  assert.deepEqual(JSON.parse(list.stdout), [
    { id: 'entity:sensor.cost', source: 'entity', domain: 'template', entities: ['sensor.cost'] },
    { id: 'group.Missing', source: 'config_entry', domain: 'group', entities: [] },
    {
      id: 'utility_meter.01Meter',
      source: 'config_entry',
      domain: 'utility_meter',
      name: 'Power',
      entities: ['select.tariff', 'sensor.off_peak', 'sensor.peak']
    }
  ]);
  assert.equal(calls.length, 14);
  assert.equal(new Set(calls).size, 14);
  assert.equal(fetch.requests.length, 0);
  const entry = await run(['get', 'helper', 'group.Missing']);
  assert.partialDeepStrictEqual(JSON.parse(entry.stdout), {
    configEntry: 'Missing',
    supportsOptions: false,
    state: 'setup_error',
    entities: []
  });
  assert.equal(
    JSON.parse((await run(['get', 'helper', 'entity:sensor.cost'])).stdout).source,
    'entity'
  );
  assert.match((await run(['get', 'helper', 'group.missing'])).stderr, /^not_found:/);
});

test('filter helper records before counting or limiting, not their entities', async () => {
  const { run } = await inventory();
  const get = async (...args: string[]) =>
    JSON.parse((await run(['get', 'helper', ...args])).stdout);
  assert.deepEqual(
    await get('--domain', 'utility_meter', '--search', 'Power PEAK tariff', '--count'),
    { count: 1 }
  );
  assert.deepEqual(await get('--domain', 'group', '--search', 'PEAK'), []);
  assert.deepEqual(
    await get('--search', '01meter', '--limit', '1'),
    await get('--search', 'poWER')
  );
  assert.equal((await get('--search', 'poWER'))[0].id, 'utility_meter.01Meter');
});

test('entry IDs navigate from registry-only entities to integration details', async () => {
  const { run } = await inventory();
  const entity = JSON.parse((await run(['get', 'entity', 'sensor.off_peak'])).stdout);
  assert.equal(entity.configEntry, '01Meter');
  const integration = JSON.parse((await run(['get', 'integration', entity.configEntry])).stdout);
  assert.equal(integration.supportsOptions, true);
  assert.equal(
    JSON.parse((await run(['get', 'helper', 'utility_meter.01Meter'])).stdout).configEntry,
    integration.id
  );
});

test('discovery IDs never claim ownership or export partial documents', async () => {
  const { run, ha } = await setup();
  const cwd = await tempDir();
  const requests = ['utility_meter.01JGFNKZ2GMEHB2BFZ2FAEXAMP', 'entity:sensor.cost'].flatMap(
    (id) => [
      ['get', 'helper', id, '--config'],
      ['apply', 'helper', id, '--file', '-'],
      ['delete', 'helper', id],
      ['sync', 'pull', 'helper', id]
    ]
  );
  await Promise.all(
    requests.map(async (args) => {
      const result = await run(args, 'name: X', { cwd });
      assert.match(
        result.stderr,
        /^conflict:.*\nhint: .*hactl get (integration|entity)/,
        args.join(' ')
      );
      assert.equal(result.stdout, '');
    })
  );
  assert.deepEqual(await readdir(cwd), []);
  assert.deepEqual(ha.urls, []);
});

test('invalid helper workspace file rejects the batch before connecting', async () => {
  const { run, ha } = await setup();
  const cwd = await tree({
    'helpers/input_boolean.valid.yaml': 'name: Valid',
    'helpers/template.01JGFNKZ2GMEHB2BFZ2FAEXAMP.yaml': 'name: Bad'
  });
  const result = await run(['sync', 'push'], undefined, { cwd });
  assert.match(result.stderr, /^config_error:/);
  assert.deepEqual(ha.urls, []);
});

test('storage and YAML keep their stable IDs across renames and targeted reads skip discovery', async () => {
  const { store, run, ha } = await setup();
  store.helpers.set('input_boolean.guest', {
    domain: 'input_boolean',
    id: 'guest',
    settings: { id: 'guest', name: 'Guest' }
  });
  for (const id of ['guest', 'yaml']) {
    const entity_id = `input_boolean.new_${id}`;
    store.entities.push({ entity_id, platform: 'input_boolean', unique_id: id, original_name: id });
    store.pushState(entity_id, 'off');
  }
  const rows = JSON.parse((await run(['get', 'helper'])).stdout);
  assert.deepEqual(rows, [
    {
      id: 'input_boolean.guest',
      domain: 'input_boolean',
      name: 'Guest',
      source: 'storage',
      entities: ['input_boolean.new_guest'],
      hash: configHash({ name: 'Guest' })
    },
    {
      id: 'input_boolean.yaml',
      domain: 'input_boolean',
      name: 'yaml',
      source: 'yaml',
      entities: ['input_boolean.new_yaml']
    }
  ]);
  ha.failures['manifest/list'] = 'unavailable';
  const failed = await run(['get', 'helper']);
  assert.equal(failed.stdout, '');
  assert.match(failed.stderr, /^ha_error:/);
  assert.deepEqual(JSON.parse((await run(['get', 'helper', 'input_boolean.guest'])).stdout), {
    ...rows[0],
    config: { name: 'Guest' }
  });
  assert.deepEqual(
    JSON.parse((await run(['get', 'helper', 'input_boolean.yaml'])).stdout),
    rows[1]
  );
});
