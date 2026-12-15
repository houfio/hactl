import assert from 'node:assert/strict';
import { test } from 'node:test';
import { capabilityTable } from '../src/cli/capabilities.ts';
import { kinds, validateRoutes, type ApplyKind, type SyncKind } from '../src/kinds/index.ts';
import { getResource } from '../src/operations/get.ts';
import { setup } from './helpers.ts';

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

test('the capability index excludes unsupported operations and rejects collisions', () => {
  const writable: ApplyKind = 'integration';
  const syncable: SyncKind = 'automation';
  // @ts-expect-error services are read-only
  const readOnly: ApplyKind = 'service';
  // @ts-expect-error delete-only integrations cannot be synchronized
  const notSyncable: SyncKind = 'integration';
  assert.equal(writable, notSyncable);
  assert.ok([readOnly, writable, syncable].every((name) => kinds.some((k) => k.name === name)));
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
