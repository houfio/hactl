import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { configHash } from '../../src/apply/store.ts';
import { saveAsHa } from './helpers.ts';
import { automationConfig, setup, readLock } from './sync-helpers.ts';

const lampDevice = {
  id: 'dev-lamp',
  name: 'Desk lamp',
  manufacturer: 'Acme',
  model: 'X1 Lamp',
  identifiers: [['zha', 'abc']],
  labels: []
};

const lampHeader = '# hactl: Acme X1 Lamp, Desk lamp (zha)';

for (const [label, device, first] of [
  ['describes the device', lampDevice, lampHeader],
  ['is one line, also for a name with a line break', { name: 'Desk\nlamp' }, '# hactl: Desk lamp'],
  [
    'shows the HA name, not the name a user set',
    { name: 'Desk lamp', name_by_user: 'Reading light' },
    '# hactl: Desk lamp'
  ],
  ['holds only a name when nothing else is known', { name: 'Backup' }, '# hactl: Backup'],
  ['is left out when there is nothing to describe', { name: null, model: null }, undefined]
] as const)
  test(`the header of a pulled device ${label}`, async () => {
    const { run, cwd, store } = await setup();
    store.devices.push({ labels: [], ...device, id: 'dev-lamp' });
    const result = await run(['sync', 'pull', 'device', 'dev-lamp']);
    assert.equal(result.exitCode, 0, result.stderr);
    const file = await readFile(join(cwd, 'devices', 'dev-lamp.yaml'), 'utf8');
    assert.deepEqual(
      file.split('\n').filter((line) => line.startsWith('#')),
      first === undefined ? [] : [first]
    );
    if (first !== undefined) assert.ok(file.startsWith(`${first}\n`), file);
  });

/** A pulled lamp, its file and the file's content below the header. */
async function pulledLamp() {
  const env = await setup();
  env.store.devices.push({ ...lampDevice });
  await env.run(['sync', 'pull', 'device', 'dev-lamp']);
  const file = join(env.cwd, 'devices', 'dev-lamp.yaml');
  const body = (await readFile(file, 'utf8')).split('\n').slice(1).join('\n');
  return { ...env, file, body };
}

const stale = '# hactl: Acme X1 Lamp, Old name (zha)';
const crlf = (text: string) => text.replaceAll('\n', '\r\n');

for (const [label, before, after] of [
  [
    'leaves a current header alone',
    (body: string) => `${lampHeader}\n${body}`,
    (body: string) => `${lampHeader}\n${body}`
  ],
  [
    'replaces a stale header and keeps every other byte',
    (body: string) => `${stale}\n# my shelf spot\n${body}`,
    (body: string) => `${lampHeader}\n# my shelf spot\n${body}`
  ],
  [
    'inserts the header above a user comment',
    (body: string) => `# under the desk\n${body}`,
    (body: string) => `${lampHeader}\n# under the desk\n${body}`
  ],
  [
    'inserts the header after a BOM',
    (body: string) => `\uFEFF${body}`,
    (body: string) => `\uFEFF${lampHeader}\n${body}`
  ],
  [
    'inserts the header before a document marker',
    (body: string) => `---\n${body}`,
    (body: string) => `${lampHeader}\n---\n${body}`
  ],
  [
    'replaces a header with CRLF line endings',
    (body: string) => crlf(`${stale}\n${body}`),
    (body: string) => crlf(`${lampHeader}\n${body}`)
  ],
  [
    'inserts a header with CRLF line endings',
    (body: string) => crlf(body),
    (body: string) => crlf(`${lampHeader}\n${body}`)
  ]
] as const)
  test(`pull ${label}`, async () => {
    const { run, file, body } = await pulledLamp();
    await writeFile(file, before(body));
    const rows =
      before(body) === after(body) ? [] : [{ kind: 'device', id: 'dev-lamp', operation: 'update' }];
    assert.deepEqual((await run(['sync', 'pull', '--dry-run'])).json(), rows);
    assert.deepEqual((await run(['sync', 'pull'])).json(), rows);
    assert.equal(await readFile(file, 'utf8'), after(body));
  });

test('the lock and push ignore the header', async () => {
  const { run, cwd, file, body } = await pulledLamp();
  assert.deepEqual(await readLock(cwd), {
    device: { 'dev-lamp': { hash: configHash({ labels: [] }) } }
  });
  await writeFile(file, `# hactl: hand-edited\n${body}`);
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), []);
});

test('pull removes a leftover header when the item has nothing to describe', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ id: 'dev-blank', name: null, manufacturer: null, model: null });
  await run(['sync', 'pull', 'device', 'dev-blank']);
  const file = join(cwd, 'devices', 'dev-blank.yaml');
  const body = await readFile(file, 'utf8');
  await writeFile(file, `# hactl: leftover\n${body}`);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await readFile(file, 'utf8'), body);
});

test('a locally edited file keeps its stale header and is skipped', async () => {
  const { run, file } = await pulledLamp();
  const edited = `${stale}\nname: Elsewhere\nlabels: []\n`;
  await writeFile(file, edited);
  assert.deepEqual((await run(['sync', 'pull'])).json(), [
    { kind: 'device', id: 'dev-lamp', operation: 'skip', local: 'modified' }
  ]);
  assert.equal(await readFile(file, 'utf8'), edited);
});

test('a kind without a header gets none and keeps a similar comment', async () => {
  const configs = new Map<string, unknown>([
    ['automation:evening', saveAsHa('automation', 'evening', automationConfig)]
  ]);
  const { run, cwd } = await setup(configs);
  await run(['sync', 'pull', 'automation', 'evening']);
  const file = join(cwd, 'automations', 'evening.yaml');
  const pulled = await readFile(file, 'utf8');
  assert.doesNotMatch(pulled, /# hactl:/);
  const commented = `# hactl: notes\n${pulled}`;
  await writeFile(file, commented);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await readFile(file, 'utf8'), commented);
});
