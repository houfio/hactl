import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { saveAsHa } from './helpers.ts';
import { automationConfig, scriptConfig, sceneConfig, setup } from './sync-helpers.ts';

test('editable JSON round trips without a workspace or writes', async () => {
  const { run, store, cwd } = await setup();
  store.configs.set('automation:evening', saveAsHa('automation', 'evening', automationConfig));
  store.configs.set('script:wake_up', saveAsHa('script', 'wake_up', scriptConfig));
  store.configs.set('scene:party', saveAsHa('scene', 'party', sceneConfig));
  store.helpers.set('input_boolean.guest', {
    domain: 'input_boolean',
    id: 'guest',
    settings: { id: 'guest', name: 'Guest' }
  });
  store.dashboards.set('my-home', {
    itemId: 'd1',
    url_path: 'my-home',
    title: 'Home',
    icon: null,
    mode: 'storage',
    show_in_sidebar: true,
    require_admin: false,
    body: { views: [] }
  });
  const items = [
    ['automation', 'evening'],
    ['script', 'wake_up'],
    ['scene', 'party'],
    ['helper', 'input_boolean.guest'],
    ['dashboard', 'my-home'],
    ['area', 'kitchen'],
    ['floor', 'ground'],
    ['label', 'night'],
    ['entity', 'light.kitchen'],
    ['device', 'dev-kitchen']
  ] as const;
  await Promise.all(
    items.map(async ([kind, id]) => {
      const result = await run(['get', kind, id, '--config']);
      assert.equal(result.exitCode, 0, result.stderr);
      const preview = await run(['apply', kind, id, '--file', '-', '--dry-run'], result.stdout);
      assert.equal(preview.exitCode, 0, preview.stderr);
      assert.equal(JSON.parse(preview.stdout).operation, 'noop', kind);
    })
  );
  assert.deepEqual(await readdir(cwd), []);
  assert.ok(!store.events.some((event) => /\/(create|update|delete|save)$/.test(event)));
});

test('editable export rejects incompatible options before connecting', async () => {
  const { run, store } = await setup();
  await Promise.all(
    [
      ['entity'],
      ['entity', 'light.kitchen', '--domain', 'light'],
      ['device', 'd1', '--diagnostics'],
      ['area', 'kitchen', '--count'],
      ['component', 'demo'],
      ['integration', 'c1']
    ].map(async (args) => {
      const result = await run(['get', ...args, '--config']);
      assert.match(result.stderr, /usage_error/);
      assert.equal(result.stdout, '');
    })
  );
  assert.deepEqual(store.events, []);
});
