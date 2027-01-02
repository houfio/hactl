import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { tempDir } from '../temp-dir.ts';
import { saveAsHa, setup } from './helpers.ts';

for (const phase of ['guard', 'verification']) {
  test(`device ${phase} ignores the preflight snapshot`, async () => {
    const { store, ha, run } = await setup();
    const cwd = await tempDir();
    const local = (...args: string[]) => run(['sync', ...args], undefined, { cwd });
    assert.equal((await local('pull', 'device', 'dev-kitchen')).exitCode, 0);
    const lock = join(cwd, 'hactl-lock.json');
    const before = await readFile(lock);
    await writeFile(join(cwd, 'devices/dev-kitchen.yaml'), 'name: Edited\narea: kitchen\n');
    let reads = 0,
      writes = 0;
    ha.onCommand = (cmd) => {
      if (cmd === 'config/device_registry/update') writes++;
      if (cmd === 'config/device_registry/list' && ++reads === (phase === 'guard' ? 2 : 3)) {
        const device = store.devices.find((d) => d['id'] === 'dev-kitchen');
        assert.ok(device);
        device['name_by_user'] = 'Changed remotely';
      }
    };
    const result = await local('push', '--force');
    assert.equal(result.stdout, '');
    assert.match(
      result.stderr,
      phase === 'guard' ? /^conflict: .*changed in Home Assistant/ : /^ha_error: .*did not verify/
    );
    assert.equal(writes, phase === 'guard' ? 0 : 1);
    assert.deepEqual(await readFile(lock), before);
  });
}

test('inspection inventories are bounded independently of managed device count', async () => {
  const { store, ha, run, fetch, ssh } = await setup();
  const cwd = await tempDir();
  const local = (...args: string[]) => run(args, undefined, { cwd });
  async function pull(...target: string[]) {
    const result = await local('sync', 'pull', ...target);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  ha.results['energy/get_prefs'] = {
    energy_sources: [],
    device_consumption: [{ stat_consumption: 'meter:gas' }],
    device_consumption_gas: [],
    device_consumption_water: []
  };
  ha.results['recorder/get_statistics_metadata'] = [
    { statistic_id: 'meter:gas', source: 'meter', mean_type: 0, has_sum: true }
  ];
  await pull('energy');
  /* eslint-disable no-await-in-loop -- Pulls share a lock and each inspection measures one invocation. */
  for (let i = 0; i < 5; i++) {
    const id = `zone_${i}`;
    store.areas.push({ area_id: id, name: `Zone ${i}` });
    await pull('area', id);
  }
  for (let i = 0; i < 4; i++) {
    const id = `rule_${i}`;
    store.configs.set(
      `automation:${id}`,
      saveAsHa('automation', id, {
        alias: id,
        trigger: [{ platform: 'state', entity_id: 'light.kitchen' }],
        action: [{ action: 'light.turn_on' }]
      })
    );
    await pull('automation', id);
  }
  for (const id of ['first-panel', 'second-panel']) {
    store.dashboards.set(id, {
      itemId: id,
      url_path: id,
      title: id,
      mode: 'storage',
      icon: null,
      require_admin: false,
      show_in_sidebar: true,
      body: { views: [{ title: id }] }
    });
    await pull('dashboard', id);
  }
  for (const count of [25, 50]) {
    const ids = Array.from({ length: 25 }, (_, index) => `plug_${count - index}`);
    store.devices.push(...ids.map((id, i) => ({ id, area_id: `zone_${i % 5}` })));
    await pull('device', ...ids);
    for (const args of [
      ['sync', 'status'],
      ['sync', 'push', '--dry-run'],
      ['check', '--workspace', '--references']
    ]) {
      ha.sent.length = fetch.requests.length = 0;
      const result = await local(...args);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(
        result.json(),
        args[0] === 'check' ? { valid: true, checked: count + 12, issues: [], deferred: [] } : []
      );
      const sent = ha.sent.filter((m) => m['type'] !== 'auth');
      for (const kind of ['area', 'device'])
        assert.equal(sent.filter((m) => m['type'] === `config/${kind}_registry/list`).length, 1);
      for (const type of ['get_config', 'lovelace/dashboards/list'])
        assert.equal(sent.filter((m) => m['type'] === type).length, 1);
      assert.deepEqual(
        sent
          .filter((m) => m['type'] === 'lovelace/config')
          .map((m) => m['url_path'])
          .sort(),
        ['first-panel', 'second-panel']
      );
      assert.ok(
        sent.length <= (args[1] === 'status' ? 9 : 17),
        `${args.join(' ')} sent ${sent.length} WebSocket requests`
      );
      assert.equal(fetch.requests.length, 4);
      assert.equal(ssh.calls.length, 0);
    }
  }
  /* eslint-enable no-await-in-loop */
  ha.sent.length = 0;
  assert.deepEqual((await local('sync', 'status', 'device', 'plug_1')).json(), []);
  assert.deepEqual(
    ha.sent.map((m) => m['type']),
    ['auth', 'config/device_registry/list']
  );
  ha.onCommand = (cmd, message) => {
    if (cmd === 'lovelace/config' && message?.['url_path'] === 'second-panel') ha.results[cmd] = 42;
  };
  const failed = await local('sync', 'status', 'dashboard');
  assert.equal(failed.stdout, '');
  assert.match(failed.stderr, /ha_error: .*unexpected body/);
});
