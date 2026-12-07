import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { FakeHa, FakeKeychain, haFixtures, hactl, tempDir } from './helpers.ts';

const fixtures = await haFixtures();

/** A home whose active context `home` has a token the fake HA accepts, with the standard registries. */
async function setup() {
  const home = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, 'contexts.json'),
    JSON.stringify({
      contexts: [{ name: 'home', url: 'https://ha.example', install: { type: 'haos' } }]
    })
  );
  await writeFile(join(folder, 'config.json'), JSON.stringify({ context: 'home' }));
  const keychain = new FakeKeychain();
  const ha = new FakeHa();
  keychain.tokens.set('home', ha.token);
  ha.results = { ...fixtures, 'search/related': {} };
  const related = (...args: string[]) => hactl(['related', ...args], { home, keychain, ha });
  return { related, ha };
}

test('related entity prints the related ids grouped and sorted by kind', async () => {
  const { related, ha } = await setup();
  ha.results['search/related'] = {
    device: ['dev-kitchen'],
    area: ['kitchen'],
    automation: ['automation.evening', 'automation.dawn'],
    config_entry: []
  };
  assert.deepEqual((await related('entity', 'light.kitchen')).json(), {
    area: ['kitchen'],
    automation: ['automation.dawn', 'automation.evening'],
    device: ['dev-kitchen']
  });
  const sent = ha.sent
    .filter((message) => message['type'] === 'search/related')
    .map(({ id: _id, ...rest }) => rest);
  assert.deepEqual(sent, [
    { type: 'search/related', item_type: 'entity', item_id: 'light.kitchen' }
  ]);
});

test('related integration lists the resources of a config entry', async () => {
  const { related, ha } = await setup();
  ha.results['search/related'] = {
    entity: ['sensor.outdoor_temperature'],
    config_entry: ['c1', 'e-2'],
    integration: ['hue'],
    automation: ['automation.a']
  };
  const result = await related('integration', 'c1');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    automation: ['automation.a'],
    domain: ['hue'],
    entity: ['sensor.outdoor_temperature'],
    integration: ['c1', 'e-2']
  });
  const sent = ha.sent
    .filter((message) => message['type'] === 'search/related')
    .map(({ id: _id, ...rest }) => rest);
  assert.deepEqual(sent, [{ type: 'search/related', item_type: 'config_entry', item_id: 'c1' }]);
});

test('related integration fails not_found for an unknown entry before searching', async () => {
  const { related, ha } = await setup();
  const result = await related('integration', 'e-none');
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, 'not_found: integration "e-none" does not exist\n');
  assert.equal(ha.sent.filter((message) => message['type'] === 'search/related').length, 0);
});

test('related validates devices, areas, floors and labels in their registries', async () => {
  const { related, ha } = await setup();
  ha.results['search/related'] = { entity: ['light.kitchen'] };
  await Promise.all(
    (
      [
        ['device', 'dev-kitchen'],
        ['area', 'kitchen'],
        ['floor', 'attic'],
        ['label', 'night']
      ] as [string, string][]
    ).map(async ([kind, id]) => {
      const result = await related(kind, id);
      assert.equal(result.exitCode, 0, `${kind} ${id}: ${result.stderr}`);
      assert.deepEqual(result.json(), { entity: ['light.kitchen'] });
    })
  );
});

test('related automation checks the entity exists in states or the registry', async () => {
  const { related, ha } = await setup();
  ha.results['get_states'] = [
    { entity_id: 'automation.evening', state: 'on', attributes: {}, last_changed: '2026' }
  ];
  ha.results['search/related'] = { entity: ['light.kitchen', 'switch.hidden_plug'] };
  assert.deepEqual((await related('automation', 'automation.evening')).json(), {
    entity: ['light.kitchen', 'switch.hidden_plug']
  });
});

test('an id that does not exist is not_found', async () => {
  const { related } = await setup();
  await Promise.all(
    (
      [
        ['entity', 'light.nope'],
        ['device', 'dev-nope'],
        ['area', 'nope'],
        ['floor', 'nope'],
        ['label', 'nope']
      ] as [string, string][]
    ).map(async ([kind, id]) => {
      const result = await related(kind, id);
      assert.equal(result.stdout, '', `${kind} ${id}`);
      assert.equal(result.stderr, `not_found: ${kind} "${id}" does not exist\n`, `${kind} ${id}`);
    })
  );
});

test('an unsupported kind or a wrong domain is a usage_error without connecting', async () => {
  const { related, ha } = await setup();
  await Promise.all(
    [
      ['widget', 'foo'],
      ['automation', 'light.kitchen'],
      ['script', 'automation.x']
    ].map(async (args) => {
      const result = await related(...args);
      assert.equal(result.stdout, '', args.join(' '));
      assert.match(result.stderr, /^usage_error/, args.join(' '));
    })
  );
  assert.deepEqual(ha.urls, []);
});

test('no relations prints an empty object', async () => {
  const { related } = await setup();
  assert.deepEqual((await related('entity', 'sensor.yaml_only')).json(), {});
});
