import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { runWrite } from '../../src/apply/apply.ts';
import { configHash } from '../../src/apply/store.ts';
import { withHa } from '../../src/ha/http.ts';
import {
  kinds,
  relatedKinds,
  validateRoutes,
  type WritableKind,
  type SyncKind
} from '../../src/kinds/index.ts';
import type { Filters, KindGet } from '../../src/kinds/kind.ts';
import { getResource } from '../../src/operations/get.ts';
import { overview } from '../../src/operations/overview.ts';
import { relatedResources } from '../../src/operations/related.ts';
import { search } from '../../src/operations/search.ts';
import { readLock } from '../../src/sync/lock.ts';
import { planPush } from '../../src/sync/plan.ts';
import { syncPull } from '../../src/sync/pull.ts';
import { syncPush } from '../../src/sync/push.ts';
import { haFixtures, setup, syncFolder } from './helpers.ts';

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

async function environment(options: Parameters<typeof setup>[0] = {}) {
  const { home, keychain, ha, fetch, ssh, store } = await setup(options);
  return {
    store,
    ha,
    context: {
      env: {},
      homedir: home,
      cwd: await syncFolder(),
      keychain,
      scrubToken: () => {},
      connect: ha.connect,
      fetch: fetch.fetch,
      ssh: ssh.run,
      now: () => Temporal.Now.instant()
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
  assert.deepEqual((await overview(context)).unavailable, ['integrations', 'repairs']);
  const hits = await search(context, { kind: ['entity', 'area'], limit: 1 }, 'kitchen');
  assert.deepEqual(
    hits.map(({ id, score }) => [id, score]),
    [['kitchen', 4]]
  );
  const ties = await search(context, { kind: ['entity'] }, 'sensor.');
  assert.equal(ties.length, 2);
  assert.equal(ties[0]?.score, ties[1]?.score);
  const ids = ties.map((hit) => hit.id);
  assert.deepEqual(ids, ids.toSorted());
  assert.equal(ha.closes, 4);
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
  assert.partialDeepStrictEqual(preview, [{ kind: 'helper' }, { kind: 'entity', pending: true }]);
  assert.equal(await readLock(root), undefined);
  assert.equal(await readFile(file, 'utf8'), original);
  assert.equal(store.helpers.size, 0);
  const result = await syncPush(context, {});
  assert.deepEqual(
    result,
    preview.map(({ kind, id: item, operation, local }) => ({ kind, id: item, operation, local }))
  );
  const locked = await readLock(root);
  assert.ok(locked?.entity?.[id]?.id);
  await syncPull(context, {});
  assert.deepEqual(await readLock(root), locked);
  assert.deepEqual(await syncPush(context, {}), []);
});

test('push planning resolves new references and puts missing items in reverse order', async () => {
  const { context, store } = await environment();
  const script = { alias: 'Old', sequence: [] };
  const automation = { id: 'old', alias: 'Old', triggers: [], actions: [] };
  store.configs.set('script:old', script);
  store.configs.set('automation:old', automation);
  const hash = async () => 'local';
  const plan = await withHa(context, async (ha) =>
    planPush(
      { context, ...ha },
      [
        { type: 'missing', kind: 'script', id: 'old' },
        { type: 'missing', kind: 'automation', id: 'old' },
        { type: 'missing', kind: 'scene', id: 'gone' },
        {
          type: 'file',
          kind: 'automation',
          id: 'new',
          hash,
          input: {
            alias: 'New',
            actions: [{ action: 'input_boolean.turn_on', entity_id: 'input_boolean.guest' }]
          }
        },
        { type: 'file', kind: 'helper', id: 'input_boolean.guest', input: { name: 'Guest' }, hash }
      ],
      {
        script: { old: { hash: configHash(script) } },
        automation: { old: { hash: configHash(automation) } },
        scene: { gone: { hash: configHash({}) } }
      }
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

test('the kind registry rejects collisions', () => {
  const first = kinds[0]!;
  assert.throws(() => validateRoutes([...kinds, first]), /name/);
});

test('SSH get falls back to list and enriches only the selected slice', async () => {
  const { context, ha } = await environment({ ssh: { target: 'host', install: 'haos' } });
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
