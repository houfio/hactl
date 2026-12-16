import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { runWrite } from '../src/apply/apply.ts';
import { capabilityTable } from '../src/cli/capabilities.ts';
import { withHa } from '../src/ha/http.ts';
import {
  kinds,
  relatedKinds,
  validateRoutes,
  type WritableKind,
  type SyncKind
} from '../src/kinds/index.ts';
import type { Filters, KindGet } from '../src/kinds/kind.ts';
import { getResource } from '../src/operations/get.ts';
import { overview } from '../src/operations/overview.ts';
import { relatedResources } from '../src/operations/related.ts';
import { search } from '../src/operations/search.ts';
import { readLock } from '../src/sync/lock.ts';
import { planPush } from '../src/sync/plan.ts';
import { syncPull } from '../src/sync/pull.ts';
import { syncPush } from '../src/sync/push.ts';
import { haFixtures, setup } from './helpers.ts';

type AssertFalse<T extends false> = T;
type Domain = Filters<{ domain?: string }>['domain'];
type Reader = KindGet<{ limit?: number; domain?: string }, { id: string }>;
export type InvalidCapabilities = [
  AssertFalse<'service' extends WritableKind ? true : false>,
  AssertFalse<'integration' extends SyncKind ? true : false>,
  AssertFalse<'integration' extends WritableKind ? false : true>,
  AssertFalse<'automation' extends SyncKind ? false : true>,
  AssertFalse<{ type: 'switch'; brief: string } extends Domain ? true : false>,
  AssertFalse<
    ((env: unknown, flags: { domain: number }) => Promise<[]>) extends Reader['list'] ? true : false
  >
];

async function environment() {
  const { home, keychain, ha, fetch, ssh, store } = await setup();
  return {
    store,
    ha,
    context: {
      env: {},
      homedir: home,
      cwd: home,
      keychain,
      scrubToken: () => {},
      connect: ha.connect,
      fetch: fetch.fetch,
      ssh: ssh.run,
      now: () => new Date()
    }
  };
}

test('helper reads are filtered, cached independently and fail on malformed results', async () => {
  const { context, ha } = await environment();
  const commands: string[] = [];
  ha.onCommand = (command, message) => {
    commands.push(command);
    if (command === 'config_entries/get') assert.deepEqual(message?.['type_filter'], ['helper']);
  };
  ha.results['config_entries/get'] = [
    { domain: 'group', entry_id: 'CaseSensitive', supports_options: false }
  ];
  ha.results['manifest/list'] = [
    { domain: 'template', integration_type: 'helper' },
    { domain: 'unknown' }
  ];
  ha.results['entity/source'] = { 'sensor.a': { domain: 'template' }, 'sensor.b': {} };
  await withHa(context, async ({ read }) => {
    assert.equal((await read('helperEntries'))[0]?.supports_options, false);
    assert.equal((await read('manifests'))[1]?.integration_type, undefined);
    assert.equal((await read('entitySources'))['sensor.a']?.domain, 'template');
    assert.equal((await read('entitySources'))['sensor.b']?.domain, undefined);
  });
  assert.deepEqual(commands, ['config_entries/get', 'manifest/list', 'entity/source']);
  ha.results['manifest/list'] = [{ domain: 42 }];
  await assert.rejects(
    withHa(context, ({ read }) => read('manifests')),
    /manifest\/list/
  );
});

test('discovery without a CLI preserves partial reads, ranking and ID validation', async () => {
  const { context, ha } = await environment();
  ha.results = { ...(await haFixtures()), get_config: { version: '2026.12.0', state: 'RUNNING' } };
  ha.failures['config_entries/get'] = { code: 'unauthorized', message: 'denied' };
  ha.failures['repairs/list_issues'] = { code: 'unknown_command', message: 'unavailable' };
  const automation = relatedKinds.find((kind) => kind.name === 'automation');
  assert.ok(automation);
  await assert.rejects(relatedResources(context, automation, 'light.desk'));
  assert.deepEqual(ha.urls, []);
  assert.deepEqual((await overview(context)).unavailable, ['integrations', 'repairs']);
  const hits = await search(context, { type: ['entity', 'area'], limit: 1 }, 'kitchen');
  assert.deepEqual(
    hits.map(({ id, score }) => [id, score]),
    [['kitchen', 4]]
  );
  const ties = await search(context, { type: ['entity'] }, 'sensor.');
  assert.equal(ties.length, 2);
  assert.equal(ties[0]?.score, ties[1]?.score);
  const ids = ties.map((hit) => hit.id);
  assert.deepEqual(ids, ids.toSorted());
  assert.equal(ha.closes, 3);
});

test('direct apply returns previews and verified results without terminal I/O', async () => {
  const { context, store, ha } = await environment();
  const input = { ...context, readStdin: async () => 'alias: Test\nsequence: []' };
  const file = { file: '-' };
  await assert.rejects(
    runWrite({ ...input, readStdin: async () => '[]' }, file, 'script', 'sample'),
    /mapping/
  );
  assert.deepEqual(ha.urls, []);
  const preview = await runWrite(input, { ...file, dryRun: true }, 'script', 'sample');
  assert.equal(preview.operation, 'create');
  assert.ok(!store.configs.has('script:sample'));
  const written = await runWrite(input, file, 'script', 'sample');
  assert.partialDeepStrictEqual(written, { operation: 'create', verified: true });
  assert.equal((await runWrite(input, file, 'script', 'sample')).operation, 'noop');
  assert.equal((await runWrite(input, { delete: true }, 'script', 'sample')).operation, 'delete');
  assert.ok(!store.configs.has('script:sample'));
});

test('sync previews the execution order without touching live or workspace state', async () => {
  const { context, store } = await environment();
  const id = 'input_boolean.guest_mode';
  const root = context.cwd;
  await mkdir(join(root, 'helpers'));
  await mkdir(join(root, 'entities'));
  await writeFile(join(root, 'helpers', `${id}.yaml`), 'name: Guest mode\n');
  const file = join(root, 'entities', `${id}.yaml`);
  const original = 'aliases: [night]\n';
  await writeFile(file, original);
  const preview = await syncPush(context, { dryRun: true });
  assert.ok(Array.isArray(preview));
  assert.partialDeepStrictEqual(preview, [{ kind: 'helper' }, { kind: 'entity', pending: true }]);
  assert.equal(await readLock(root), undefined);
  assert.equal(await readFile(file, 'utf8'), original);
  assert.equal(store.helpers.size, 0);
  const result = await syncPush(context, {});
  assert.ok(!Array.isArray(result));
  assert.deepEqual(
    result.operations,
    preview.map(({ kind, id: item, operation }) => ({ kind, id: item, operation }))
  );
  const locked = await readLock(root);
  assert.ok(locked?.entity?.[id]?.id);
  await syncPull(context, undefined, false);
  assert.deepEqual(await readLock(root), locked);
  assert.deepEqual(await syncPush(context, {}), { operations: [], restartRequired: false });
});

test('push planning resolves new references and puts missing items in reverse order', async () => {
  const { context, store } = await environment();
  store.configs.set('script:old', { alias: 'Old', sequence: [] });
  store.configs.set('automation:old', { id: 'old', alias: 'Old', triggers: [], actions: [] });
  const plan = await withHa(context, async ({ session, active }) =>
    planPush(
      { context, active, session },
      [
        { type: 'missing', kind: 'script', id: 'old' },
        { type: 'missing', kind: 'automation', id: 'old' },
        { type: 'missing', kind: 'scene', id: 'gone' },
        {
          type: 'file',
          kind: 'automation',
          id: 'new',
          input: {
            alias: 'New',
            actions: [{ action: 'input_boolean.turn_on', entity_id: 'input_boolean.guest' }]
          }
        },
        { type: 'file', kind: 'helper', id: 'input_boolean.guest', input: { name: 'Guest' } }
      ],
      {}
    )
  );
  assert.deepEqual(
    plan.ordered.map((step) => `${step.type}:${step.op.kind}`),
    ['write:helper', 'write:automation', 'delete:automation', 'unlock:scene', 'delete:script']
  );
  assert.ok(
    !plan.checks
      .flatMap((check) => check.issues)
      .some((issue) => issue.id === 'input_boolean.guest')
  );
});

test('the capability index excludes unsupported operations and rejects collisions', () => {
  const first = kinds[0]!;
  assert.throws(() => validateRoutes([...kinds, { ...first, plural: 'other' }]), /name/);
  assert.throws(() => validateRoutes([...kinds, { ...first, name: 'other' }]), /plural/);
  const rows = capabilityTable().split('\n').slice(1);
  assert.deepEqual(
    rows.map((row) => row.split(/\s+/)[0]),
    kinds.map((k) => k.name)
  );
  assert.match(
    rows.find((row) => row.startsWith('component'))!,
    /needs SSH/
  );
  assert.match(
    rows.find((row) => row.startsWith('integration'))!,
    /yes\s+no\s+no\s+yes/
  );
});

test('SSH get falls back to list and enriches only the selected slice', async () => {
  const { context, ha } = await environment();
  const items = [{ id: 'a' }, { id: 'b' }];
  const enriched: string[] = [];
  const read = getResource('sample', {
    ssh: true,
    brief: '',
    help: '',
    idBrief: '',
    summary: ['id'],
    one: async () => undefined,
    list: async () => items,
    enrich: async (_, slice) => {
      enriched.push(...slice.map((item) => item.id));
      return slice;
    }
  });
  assert.deepEqual(await read(context, {}, 'b'), items[1]);
  assert.deepEqual(await read(context, { count: true }), { count: 2 });
  assert.deepEqual(await read(context, { limit: 1 }), [items[0]]);
  assert.deepEqual(enriched, ['a']);
  assert.deepEqual(ha.urls, []);
});
