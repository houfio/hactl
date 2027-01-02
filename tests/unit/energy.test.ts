import assert from 'node:assert/strict';
import { readFile, readdir, rename, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { tempDir } from '../temp-dir.ts';
import { setup } from './helpers.ts';

const get = 'energy/get_prefs';
const save = 'energy/save_prefs';
const metadata = 'recorder/get_statistics_metadata';
const empty = {
  energy_sources: [],
  device_consumption: [],
  device_consumption_water: [],
  device_consumption_gas: []
};
const consumer = { stat_consumption: 'external:plug' };
const initial = {
  ...empty,
  device_consumption: [consumer],
  energy_sources: [{ type: 'solar', stat_energy_from: 'sensor.sun' }]
};
const apply = ['apply', 'energy', '--file', '-'];

test('singleton commands reject IDs and collection flags without contacting HA', async () => {
  const { ha, run } = await setup();
  const cases = [
    ['get', 'energy', 'preferences'],
    ['get', 'energy', '--limit', '1'],
    ['get', 'energy', '--count'],
    [...apply, 'preferences'],
    ['apply', 'energy', '--delete'],
    ['sync', 'pull', 'energy', 'preferences'],
    ['sync', 'forget', 'energy', 'preferences'],
    ['sync', 'status', 'energy', 'preferences'],
    ['apply', 'entity', '--file', '-'],
    ['sync', 'forget', 'entity']
  ];
  await Promise.all(
    cases.map(async (args) => assert.match((await run(args, '{}')).stderr, /usage_error/))
  );
  assert.deepEqual(ha.urls, []);
});

async function fixture() {
  const { ha, run } = await setup();
  ha.results[get] = initial;
  ha.results[metadata] = ['external:plug', 'sensor.sun'].map((statistic_id) => ({
    statistic_id,
    source: 'external',
    mean_type: 0,
    has_sum: true
  }));
  ha.results[save] = {};
  const writes: Record<string, unknown>[] = [];
  ha.onCommand = (command, message) => {
    if (command !== save || !message) return;
    const { id: _id, type: _type, ...fields } = message;
    writes.push(fields);
    ha.results[get] = { ...(ha.results[get] as object), ...fields };
  };
  const cwd = await tempDir();
  return { ha, writes, cwd, run: (args: string[], input?: string) => run(args, input, { cwd }) };
}

test('an unchanged Energy snapshot checks references and requires Recorder', async () => {
  const { run, ha, writes } = await fixture();
  assert.equal((await run(['sync', 'pull', 'energy'])).exitCode, 0);
  ha.results[metadata] = [
    { statistic_id: 'external:plug', source: 'external', mean_type: 0, has_sum: true }
  ];
  const args = ['check', '--workspace', '--references'];
  const result = JSON.parse((await run(args)).stdout);
  assert.equal(result.issues.length, 1);
  assert.partialDeepStrictEqual(result.issues[0], {
    file: 'energy.yaml',
    path: 'energy_sources[0].stat_energy_from',
    target: { kind: 'statistic', id: 'sensor.sun' }
  });
  const push = ['sync', 'push', 'energy'];
  const issue = {
    path: 'energy_sources[0].stat_energy_from',
    target: { kind: 'statistic', id: 'sensor.sun' }
  };
  assert.partialDeepStrictEqual((await run([...push, '--dry-run'])).json(), [
    { operation: 'noop', issues: [issue] }
  ]);
  assert.match((await run(push)).stderr, /not_found: .*sensor.sun/);
  assert.match((await run(['sync', 'push'])).stderr, /not_found: .*sensor.sun/);
  const input = JSON.stringify({ energy_sources: initial.energy_sources });
  assert.partialDeepStrictEqual((await run([...apply, '--dry-run'], input)).json(), {
    issues: [issue]
  });
  assert.match((await run(apply, input)).stderr, /not_found: .*sensor.sun/);
  ha.failures[metadata] = { code: 'unknown_command', message: 'Unknown command' };
  assert.match((await run([...push, '--allow-unknown-refs'])).stderr, /ha_error:/);
  const error = await run(args);
  assert.equal(error.stdout, '');
  assert.match(error.stderr, /recorder/i);
  assert.deepEqual(writes, []);
  delete ha.failures[metadata];
  const override = await run([...apply, '--allow-unknown-refs'], input);
  assert.equal(override.exitCode, 0, override.stderr);
  assert.equal(writes.length, 1);
});

test('Energy checks price entities and skips Recorder when no statistics are referenced', async () => {
  const { run, ha, writes } = await fixture();
  ha.results['get_states'] = [];
  ha.results['config/entity_registry/list'] = [];
  const input = JSON.stringify({
    energy_sources: [
      { type: 'gas', stat_energy_from: 'external:plug', entity_energy_price: 'sensor.missing' }
    ]
  });
  assert.match((await run(apply, input)).stderr, /not_found: .*sensor.missing/);
  assert.deepEqual(writes, []);
  ha.sent.length = 0;
  assert.equal((await run([...apply, '--dry-run'], '{}')).exitCode, 0);
  assert.ok(!ha.sent.some((m) => m['type'] === metadata));
});

test('Energy reads only managed lists and excludes derived rates from hashes', async () => {
  const { run, ha, writes } = await fixture();
  const grid = { type: 'grid', power_config: { stat_rate_inverted: 'sensor.grid' } };
  const battery = {
    type: 'battery',
    stat_energy_from: 'sensor.out',
    stat_energy_to: 'sensor.in',
    power_config: { stat_rate: 'sensor.battery' }
  };
  const solar = { type: 'solar', stat_energy_from: 'sensor.solar', stat_rate: 'sensor.rate' };
  ha.results[get] = {
    ...initial,
    energy_sources: [
      { ...grid, stat_rate: 'sensor.generated', stat_cost: null },
      solar,
      { ...battery, stat_rate: 'sensor.battery' }
    ],
    fixed_costs: {},
    extra: []
  };
  const detail = JSON.parse((await run(['get', 'energy'])).stdout);
  assert.deepEqual(detail.unmanaged, ['extra', 'fixed_costs']);
  assert.equal(detail.id, 'preferences');
  assert.deepEqual(detail.config, { ...initial, energy_sources: [grid, solar, battery] });
  ha.results[get] = detail.config;
  assert.equal(JSON.parse((await run(['get', 'energy'])).stdout).hash, detail.hash);
  const exported = await run(['get', 'energy', '--config']);
  assert.deepEqual(JSON.parse(exported.stdout), detail.config);
  assert.equal(
    JSON.parse((await run([...apply, '--dry-run'], exported.stdout)).stdout).operation,
    'noop'
  );
  assert.deepEqual(writes, []);
});

test('only explicit missing Energy preferences allow initialization', async () => {
  const { run, ha, writes } = await fixture();
  ha.failures[get] = { code: 'not_found', message: 'No prefs' };
  assert.match((await run(['get', 'energy'])).stderr, /not_found: .*Energy/);
  assert.equal(JSON.parse((await run([...apply, '--dry-run'], '{}')).stdout).operation, 'create');
  ha.failures[get] = { code: 'unknown_command', message: 'Unknown command' };
  assert.match((await run(apply, '{}')).stderr, /ha_error/);
  delete ha.failures[get];
  ha.results[get] = { energy_sources: [{ type: 'unknown' }] };
  assert.match((await run(apply, '{}')).stderr, /ha_error/);
  assert.deepEqual(writes, []);
});

test('Energy replaces omitted sections, guards the whole document and preserves unmanaged data', async () => {
  const { run, ha, writes } = await fixture();
  ha.results[get] = {
    ...initial,
    device_consumption: [consumer, { stat_consumption: 'sensor.old' }],
    fixed_costs: { daily: 3 }
  };
  const input = JSON.stringify({ device_consumption: [consumer] });
  const preview = await run([...apply, '--dry-run'], input);
  assert.match(preview.stdout, /sensor.old/);
  assert.match(preview.stdout, /sensor.sun/);
  const { hash } = JSON.parse(preview.stdout);
  assert.match((await run([...apply, '--if-hash', '0'.repeat(64)], input)).stderr, /conflict/);
  assert.deepEqual(writes, []);
  const result = await run([...apply, '--if-hash', hash], input);
  assert.equal(result.exitCode, 0, result.stderr);
  const expected = { ...empty, device_consumption: [consumer] };
  assert.deepEqual(writes, [expected]);
  assert.deepEqual(ha.results[get], { ...expected, fixed_costs: { daily: 3 } });
  assert.equal(JSON.parse((await run(apply, JSON.stringify(expected))).stdout).operation, 'noop');
  assert.equal(JSON.parse((await run(apply, '{}')).stdout).verified, true);
  assert.deepEqual(writes, [expected, empty]);
});

test('invalid input cannot clear preferences and a save reply never substitutes for verification', async () => {
  const { run, ha, writes } = await fixture();
  const invalid = [
    '',
    '  ',
    'typo: []',
    'device_consumption: null',
    'device_consumption: [{}]',
    'energy_sources: [{type: grid}]',
    'energy_sources: [{type: solar, stat_energy_from: sensor.a, typo: 1}]'
  ];
  await Promise.all(
    invalid.map(async (input) => assert.match((await run(apply, input)).stderr, /usage_error/))
  );
  assert.deepEqual(writes, []);
  ha.onCommand = () => {};
  ha.failures[save] = 'rejected';
  assert.match((await run(apply, '{}')).stderr, /ha_error: .*rejected/);
  delete ha.failures[save];
  ha.results[save] = empty;
  assert.match((await run(apply, '{}')).stderr, /did not verify/);
});

test('Energy sync owns only the root snapshot and never resets on file removal', async () => {
  const { cwd, run, ha, writes } = await fixture();
  const file = join(cwd, 'energy.yaml');
  const lock = join(cwd, 'hactl-lock.json');
  await writeFile(join(cwd, 'other.yaml'), 'unrelated');
  const pull = ['sync', 'pull', 'energy'];
  const push = ['sync', 'push'];
  assert.match((await run([...pull, '--dry-run'])).stdout, /create/);
  assert.deepEqual(await readdir(cwd), ['other.yaml']);
  const pulled = await run(pull);
  assert.equal(pulled.exitCode, 0, pulled.stderr);
  assert.deepEqual(JSON.parse(pulled.stdout), [
    { kind: 'energy', id: 'preferences', operation: 'create', remote: 'added' }
  ]);
  const { hash } = JSON.parse((await run(['get', 'energy'])).stdout);
  assert.deepEqual(JSON.parse(await readFile(lock, 'utf8')), {
    version: 1,
    items: { energy: { preferences: { hash } } }
  });
  assert.deepEqual(JSON.parse((await run(['sync', 'status', 'energy'])).stdout), []);
  assert.equal((await run(push)).exitCode, 0);
  await writeFile(file, JSON.stringify({ device_consumption: [consumer] }));
  assert.match((await run([...push, 'energy', '--dry-run'])).stdout, /sensor.sun/);
  assert.match((await run([...push, '--dry-run'])).stdout, /sensor.sun/);
  assert.deepEqual(writes, []);
  const result = await run(push);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(writes, [{ ...empty, device_consumption: [consumer] }]);
  await writeFile(file, JSON.stringify({ ...empty, device_consumption: [consumer] }));
  assert.deepEqual(JSON.parse((await run(['sync', 'status'])).stdout), []);
  await rename(file, join(cwd, 'saved.yaml'));
  assert.match((await run([...push, 'energy', '--force'])).stderr, /^config_error:/);
  assert.match(
    (await run([...push, '--force'])).stderr,
    /config_error: .*missing.*hint: .*sync forget energy\./s
  );
  const connections = ha.urls.length;
  assert.equal((await run(['sync', 'forget', 'energy'])).exitCode, 0);
  assert.equal(ha.urls.length, connections);
  assert.equal(writes.length, 1);
});

test('Energy blocks takeover, symlinks and arbitrary lock identities', async () => {
  const { cwd, run, writes } = await fixture();
  const path = join(cwd, 'energy.yaml');
  await writeFile(path, '{}');
  assert.partialDeepStrictEqual(JSON.parse((await run(['sync', 'status', 'energy'])).stdout), [
    { local: 'added', remote: 'added' }
  ]);
  assert.match((await run(['sync', 'push'])).stderr, /conflict/);
  await rename(path, join(cwd, 'saved'));
  await symlink('saved', path);
  assert.match((await run(['sync', 'push', '--force'])).stderr, /config_error/);
  assert.match((await run(['sync', 'pull', 'energy', '--force'])).stderr, /config_error/);
  await rename(path, join(cwd, 'link'));
  await writeFile(
    join(cwd, 'hactl-lock.json'),
    JSON.stringify({ version: 1, items: { energy: { other: { hash: '0'.repeat(64) } } } })
  );
  assert.match((await run(['sync', 'status'])).stderr, /config_error.*other/);
  assert.deepEqual(writes, []);
});
