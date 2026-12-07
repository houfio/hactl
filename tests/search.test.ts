import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { FakeHa, FakeKeychain, haFixtures, hactl, tempDir } from './helpers.ts';

const fixtures = await haFixtures();

interface Hit {
  readonly type: string;
  readonly id: string;
  readonly name?: string;
  readonly state?: string;
  readonly area?: string;
  readonly score: number;
}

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
  ha.results = { ...fixtures };
  const search = (...args: string[]) => hactl(['search', ...args], { home, keychain, ha });
  return { search, ha };
}

test('a multi-token search finds an entity by name and area', async () => {
  const { search } = await setup();
  const hits = (await search('kitchen ceiling')).json() as Hit[];
  const entity = hits.find((hit) => hit.type === 'entity');
  assert.ok(entity);
  assert.equal(entity.id, 'light.kitchen');
  assert.equal(entity.state, 'on');
  assert.equal(entity.area, 'kitchen');
});

test('exact ids, id prefixes and exact names rank above word matches', async () => {
  const { search } = await setup();
  const exact = (await search('kitchen')).json() as Hit[];
  assert.deepEqual(
    exact[0],
    { type: 'area', id: 'kitchen', name: 'Kitchen', score: 4 },
    'the area id is the query'
  );
  const prefix = (await search('light')).json() as Hit[];
  assert.equal(prefix[0]?.id, 'light.kitchen');
  assert.equal(prefix[0]?.score, 3);
  const byName = (await search('hall temperature')).json() as Hit[];
  assert.equal(byName[0]?.id, 'sensor.hall_temp');
  assert.equal(byName[0]?.score, 2);
});

test('--type narrows the kinds and --limit caps the output', async () => {
  const { search } = await setup();
  const hits = (await search('kitchen', '--type', 'entity')).json() as Hit[];
  assert.ok(hits.every((hit) => hit.type === 'entity'));
  assert.deepEqual(
    hits.map((hit) => hit.id),
    ['light.kitchen']
  );
  const capped = (await search('turn', '--type', 'service', '--limit', '1')).json() as Hit[];
  assert.equal(capped.length, 1);
  const types = (await search('turn_on --type service')).json() as Hit[];
  assert.ok(types.every((hit) => hit.type === 'service'));
});

test('--type integration matches config entries by entry id, title and domain', async () => {
  const { search } = await setup();
  const byDomain = (await search('mqtt', '--type', 'integration')).json() as Hit[];
  assert.deepEqual(byDomain, [{ type: 'integration', id: 'c2', name: 'MQTT', score: 2 }]);
  const byTitle = (await search('zigbee', '--type', 'integration')).json() as Hit[];
  assert.deepEqual(byTitle, [{ type: 'integration', id: 'c3', name: 'Zigbee', score: 2 }]);
  const byId = (await search('c1', '--type', 'integration')).json() as Hit[];
  assert.deepEqual(byId, [{ type: 'integration', id: 'c1', name: 'Philips hue', score: 4 }]);
  const defaults = (await search('mqtt')).json() as Hit[];
  assert.ok(defaults.some((hit) => hit.type === 'integration' && hit.id === 'c2'));
});

test('repeated --type unions kinds', async () => {
  const { search } = await setup();
  const hits = (await search('energy', '--type', 'label', '--type', 'device')).json() as Hit[];
  assert.deepEqual(hits, [{ type: 'label', id: 'energy', name: 'Energy', score: 4 }]);
});

test('without --all registry-only entities and disabled devices stay out', async () => {
  const { search } = await setup();
  assert.deepEqual((await search('unused')).json(), []);
  assert.deepEqual((await search('strength')).json(), []);
  const all = (await search('strength', '--all')).json() as Hit[];
  assert.deepEqual(all, [
    {
      type: 'entity',
      id: 'sensor.unused',
      name: 'Signal strength',
      score: 1
    }
  ]);
});

test('invalid queries and flags are usage_error without connecting', async () => {
  const { search, ha } = await setup();
  await Promise.all(
    [
      ['   '],
      ['light', '--type', 'bogus'],
      ['light', '--limit', '0'],
      ['light', '--limit', 'many']
    ].map(async (args) => {
      const result = await search(...args);
      assert.equal(result.stdout, '', args.join(' '));
      assert.match(result.stderr, /^usage_error/, args.join(' '));
    })
  );
  assert.deepEqual(ha.urls, []);
});

test('a state holding a credential is printed redacted', async () => {
  const { search, ha } = await setup();
  ha.results['get_states'] = [
    ...((fixtures['get_states'] as unknown[]) ?? []),
    {
      entity_id: 'camera.feed',
      state: 'https://u:p@host/feed',
      attributes: { friendly_name: 'Feed' },
      last_changed: '2026'
    }
  ];
  const hits = (await search('feed')).json() as Hit[];
  assert.equal(hits[0]?.id, 'camera.feed');
  assert.equal(hits[0]?.state, 'https://REDACTED@host/feed');
});
