import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setup } from './helpers.ts';

describe('apply helper', () => {
  const helperFile = 'name: Guest mode\n';

  it('creates a helper and verifies it, then noops on the same file', async () => {
    const { run, store } = await setup();
    const created = await run(
      ['apply', 'helper', 'input_boolean.guest_mode', '--file', '-'],
      helperFile
    );
    assert.partialDeepStrictEqual(JSON.parse(created.stdout), {
      operation: 'create',
      kind: 'helper',
      id: 'input_boolean.guest_mode',
      verified: true
    });
    assert.partialDeepStrictEqual(store.helpers.get('input_boolean.guest_mode')?.settings, {
      name: 'Guest mode'
    });
    const again = await run(
      ['apply', 'helper', 'input_boolean.guest_mode', '--file', '-'],
      helperFile
    );
    assert.partialDeepStrictEqual(JSON.parse(again.stdout), { operation: 'noop' });
  });

  it('updates helper settings', async () => {
    const { run, store } = await setup();
    await run(['apply', 'helper', 'input_boolean.guest_mode', '--file', '-'], helperFile);
    const updated = await run(
      ['apply', 'helper', 'input_boolean.guest_mode', '--file', '-'],
      'name: Visitor mode\nicon: mdi:account\n'
    );
    assert.partialDeepStrictEqual(JSON.parse(updated.stdout), { operation: 'update' });
    assert.partialDeepStrictEqual(store.helpers.get('input_boolean.guest_mode')?.settings, {
      name: 'Visitor mode',
      icon: 'mdi:account'
    });
  });

  it('deletes a helper', async () => {
    const { run, store } = await setup();
    await run(['apply', 'helper', 'input_boolean.guest_mode', '--file', '-'], helperFile);
    const deleted = await run(['apply', 'helper', 'input_boolean.guest_mode', '--delete']);
    assert.partialDeepStrictEqual(JSON.parse(deleted.stdout), {
      operation: 'delete',
      verified: true
    });
    assert.equal(store.helpers.has('input_boolean.guest_mode'), false);
  });

  it('fails with usage_error for an unsupported domain without connecting', async () => {
    const { run, ha } = await setup();
    const result = await run(['apply', 'helper', 'sensor.x', '--file', '-'], 'name: X\n');
    assert.ok(result.stderr.includes('usage_error'), result.stderr);
    assert.deepEqual(ha.urls, []);
  });

  it('fails with conflict for a YAML-defined helper', async () => {
    const { run, store } = await setup();
    store.entities.push({
      entity_id: 'input_boolean.yaml_one',
      platform: 'input_boolean',
      unique_id: 'yaml_one'
    });
    store.pushState('input_boolean.yaml_one', 'off');
    const result = await run(
      ['apply', 'helper', 'input_boolean.yaml_one', '--file', '-'],
      'name: Changed\n'
    );
    assert.ok(result.stderr.includes('conflict'), result.stderr);
    assert.ok(result.stderr.includes('defined in YAML'), result.stderr);
  });

  it('fails with ha_error when HA derives a different id', async () => {
    const { run, ha } = await setup();
    ha.onCommand = (command, message) => {
      if (command === 'input_boolean/create') {
        ha.results['input_boolean/create'] = { id: 'other_id' };
        void message;
      }
    };
    const result = await run(
      ['apply', 'helper', 'input_boolean.guest_mode', '--file', '-'],
      helperFile
    );
    assert.ok(result.stderr.includes('ha_error'), result.stderr);
    assert.ok(result.stderr.includes('other_id'), result.stderr);
  });
});

describe('apply dashboard', () => {
  const dashboardFile = `title: Wall tablet
sidebar: true
config:
  views:
    - title: Home
`;

  it('creates a dashboard with metadata and body, then noops', async () => {
    const { run, store } = await setup();
    const created = await run(['apply', 'dashboard', 'wall-tablet', '--file', '-'], dashboardFile);
    assert.partialDeepStrictEqual(JSON.parse(created.stdout), {
      operation: 'create',
      kind: 'dashboard',
      id: 'wall-tablet',
      verified: true
    });
    const item = store.dashboards.get('wall-tablet');
    assert.partialDeepStrictEqual(item, { title: 'Wall tablet', show_in_sidebar: true });
    assert.deepEqual(item?.body, { views: [{ title: 'Home' }] });
    const again = await run(['apply', 'dashboard', 'wall-tablet', '--file', '-'], dashboardFile);
    assert.partialDeepStrictEqual(JSON.parse(again.stdout), { operation: 'noop' });
  });

  it('updates dashboard metadata and body', async () => {
    const { run, store } = await setup();
    await run(['apply', 'dashboard', 'wall-tablet', '--file', '-'], dashboardFile);
    const updated = await run(
      ['apply', 'dashboard', 'wall-tablet', '--file', '-'],
      'title: Kitchen tablet\nsidebar: false\nrequireAdmin: true\n'
    );
    assert.partialDeepStrictEqual(JSON.parse(updated.stdout), { operation: 'update' });
    assert.partialDeepStrictEqual(store.dashboards.get('wall-tablet'), {
      title: 'Kitchen tablet',
      show_in_sidebar: false,
      require_admin: true
    });
  });

  it('deletes a dashboard', async () => {
    const { run, store } = await setup();
    await run(['apply', 'dashboard', 'wall-tablet', '--file', '-'], dashboardFile);
    const deleted = await run(['apply', 'dashboard', 'wall-tablet', '--delete']);
    assert.partialDeepStrictEqual(JSON.parse(deleted.stdout), { operation: 'delete' });
    assert.equal(store.dashboards.has('wall-tablet'), false);
  });

  it('fails with usage_error when the file lacks title or the path has no hyphen', async () => {
    const { run } = await setup();
    const noTitle = await run(['apply', 'dashboard', 'wall-tablet', '--file', '-'], 'config: {}\n');
    assert.ok(noTitle.stderr.includes('usage_error'), noTitle.stderr);
    const noHyphen = await run(['apply', 'dashboard', 'tablet', '--file', '-'], dashboardFile);
    assert.ok(noHyphen.stderr.includes('usage_error'), noHyphen.stderr);
  });

  it('fails with conflict when HA already serves a panel at the path', async () => {
    const { run, store } = await setup();
    store.panels = { 'energy-x': {} };
    const result = await run(['apply', 'dashboard', 'energy-x', '--file', '-'], dashboardFile);
    assert.ok(result.stderr.includes('conflict'), result.stderr);
    assert.ok(result.stderr.includes('already serves a panel'), result.stderr);
  });

  it('fails with conflict for a YAML-mode dashboard', async () => {
    const { run, store } = await setup();
    store.dashboards.set('yaml-dash', {
      itemId: 'd1',
      url_path: 'yaml-dash',
      title: 'Yaml',
      icon: null,
      require_admin: false,
      show_in_sidebar: true,
      mode: 'yaml',
      body: { views: [] }
    });
    const result = await run(['apply', 'dashboard', 'yaml-dash', '--file', '-'], dashboardFile);
    assert.ok(result.stderr.includes('conflict'), result.stderr);
    assert.ok(result.stderr.includes('YAML mode'), result.stderr);
  });

  it('fails writes in recovery mode with ha_error', async () => {
    const { run, store } = await setup();
    store.recoveryMode = true;
    const result = await run(['apply', 'dashboard', 'wall-tablet', '--file', '-'], dashboardFile);
    assert.ok(result.stderr.includes('ha_error'), result.stderr);
  });
});
