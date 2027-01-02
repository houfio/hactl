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

test('sync pull device writes the header line and locks the header-less form', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ ...lampDevice });
  const result = await run(['sync', 'pull', 'device', 'dev-lamp']);
  assert.equal(result.exitCode, 0, result.stderr);
  const file = await readFile(join(cwd, 'devices', 'dev-lamp.yaml'), 'utf8');
  assert.ok(file.startsWith(`${lampHeader}\n`), file);
  assert.deepEqual(await readLock(cwd), {
    device: { 'dev-lamp': { hash: configHash({ labels: [] }) } }
  });
});

test('a kind without a header gets no hactl line', async () => {
  const configs = new Map<string, unknown>([
    ['automation:evening', saveAsHa('automation', 'evening', automationConfig)]
  ]);
  const { run, cwd } = await setup(configs);
  const result = await run(['sync', 'pull', 'automation', 'evening']);
  assert.equal(result.exitCode, 0, result.stderr);
  const file = await readFile(join(cwd, 'automations', 'evening.yaml'), 'utf8');
  assert.doesNotMatch(file, /# hactl:/);
});

test('a header text with a line break is written as one line', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ id: 'dev-nl', name: 'Desk\nlamp', labels: [] });
  const result = await run(['sync', 'pull', 'device', 'dev-nl']);
  assert.equal(result.exitCode, 0, result.stderr);
  const file = await readFile(join(cwd, 'devices', 'dev-nl.yaml'), 'utf8');
  assert.ok(file.startsWith('# hactl: Desk lamp\n'), file);
  assert.equal(file.split('\n').filter((line) => line.startsWith('#')).length, 1);
});

test('push ignores a hand-edited header line', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ ...lampDevice });
  await run(['sync', 'pull', 'device', 'dev-lamp']);
  const file = join(cwd, 'devices', 'dev-lamp.yaml');
  const pulled = await readFile(file, 'utf8');
  await writeFile(file, `# hactl: hand-edited\n${pulled.slice(pulled.indexOf('\n') + 1)}`);
  const result = await run(['sync', 'push']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), []);
});

test('the device header shows the HA name, not the user-set name', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ id: 'dev-lamp', name: 'Desk lamp', name_by_user: 'Reading light' });
  const result = await run(['sync', 'pull', 'device', 'dev-lamp']);
  assert.equal(result.exitCode, 0, result.stderr);
  const file = await readFile(join(cwd, 'devices', 'dev-lamp.yaml'), 'utf8');
  assert.ok(file.startsWith('# hactl: Desk lamp\n'), file);
  assert.match(file, /\nname: Reading light\n/);
});

test('a device with only a name gets a name-only header', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ id: 'dev-backup', name: 'Backup' });
  const result = await run(['sync', 'pull', 'device', 'dev-backup']);
  assert.equal(result.exitCode, 0, result.stderr);
  const file = await readFile(join(cwd, 'devices', 'dev-backup.yaml'), 'utf8');
  assert.ok(file.startsWith('# hactl: Backup\n'), file);
});

test('a device with nothing to describe gets no header line', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ id: 'dev-blank', name: null, manufacturer: null, model: null });
  const result = await run(['sync', 'pull', 'device', 'dev-blank']);
  assert.equal(result.exitCode, 0, result.stderr);
  const file = await readFile(join(cwd, 'devices', 'dev-blank.yaml'), 'utf8');
  assert.doesNotMatch(file, /# hactl:/);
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

test('pull replaces a stale header and keeps every other byte', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ ...lampDevice });
  await run(['sync', 'pull', 'device', 'dev-lamp']);
  const file = join(cwd, 'devices', 'dev-lamp.yaml');
  const body = (await readFile(file, 'utf8')).split('\n').slice(1).join('\n');
  await writeFile(file, `# hactl: Acme X1 Lamp, Old name (zha)\n# my shelf spot\n${body}`);
  assert.deepEqual((await run(['sync', 'pull', '--dry-run'])).json(), [
    { kind: 'device', id: 'dev-lamp', operation: 'update' }
  ]);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [{ kind: 'device', id: 'dev-lamp', operation: 'update' }]);
  assert.equal(await readFile(file, 'utf8'), `${lampHeader}\n# my shelf spot\n${body}`);
});

test('pull inserts the header above a user comment first line', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ ...lampDevice });
  await run(['sync', 'pull', 'device', 'dev-lamp']);
  const file = join(cwd, 'devices', 'dev-lamp.yaml');
  const body = (await readFile(file, 'utf8')).split('\n').slice(1).join('\n');
  await writeFile(file, `# under the desk\n${body}`);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await readFile(file, 'utf8'), `${lampHeader}\n# under the desk\n${body}`);
});

test('a current header leaves a matching file byte-for-byte unchanged', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ ...lampDevice });
  await run(['sync', 'pull', 'device', 'dev-lamp']);
  const file = join(cwd, 'devices', 'dev-lamp.yaml');
  const before = await readFile(file, 'utf8');
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), []);
  assert.equal(await readFile(file, 'utf8'), before);
});

test('a locally edited file keeps its stale header and is skipped', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ ...lampDevice });
  await run(['sync', 'pull', 'device', 'dev-lamp']);
  const file = join(cwd, 'devices', 'dev-lamp.yaml');
  const edited = '# hactl: Acme X1 Lamp, Old name (zha)\nname: Elsewhere\nlabels: []\n';
  await writeFile(file, edited);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), [
    { kind: 'device', id: 'dev-lamp', operation: 'skip', local: 'modified' }
  ]);
  assert.equal(await readFile(file, 'utf8'), edited);
});

test('a hactl line in a kind without a header stays untouched', async () => {
  const configs = new Map<string, unknown>([
    ['automation:evening', saveAsHa('automation', 'evening', automationConfig)]
  ]);
  const { run, cwd } = await setup(configs);
  await run(['sync', 'pull', 'automation', 'evening']);
  const file = join(cwd, 'automations', 'evening.yaml');
  const commented = `# hactl: notes\n${await readFile(file, 'utf8')}`;
  await writeFile(file, commented);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await readFile(file, 'utf8'), commented);
});

test('the header goes after a leading BOM', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ ...lampDevice });
  await run(['sync', 'pull', 'device', 'dev-lamp']);
  const file = join(cwd, 'devices', 'dev-lamp.yaml');
  const body = (await readFile(file, 'utf8')).split('\n').slice(1).join('\n');
  await writeFile(file, `\uFEFF${body}`);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await readFile(file, 'utf8'), `\uFEFF${lampHeader}\n${body}`);
});

test('a CRLF file keeps its line endings', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ ...lampDevice });
  await run(['sync', 'pull', 'device', 'dev-lamp']);
  const file = join(cwd, 'devices', 'dev-lamp.yaml');
  const body = (await readFile(file, 'utf8'))
    .split('\n')
    .slice(1)
    .join('\n')
    .replaceAll('\n', '\r\n');
  await writeFile(file, `# hactl: Acme X1 Lamp, Old name (zha)\r\n${body}`);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await readFile(file, 'utf8'), `${lampHeader}\r\n${body}`);
  await writeFile(file, body);
  await run(['sync', 'pull']);
  assert.equal(await readFile(file, 'utf8'), `${lampHeader}\r\n${body}`);
});

test('the header goes before a --- document marker', async () => {
  const { run, cwd, store } = await setup();
  store.devices.push({ ...lampDevice });
  await run(['sync', 'pull', 'device', 'dev-lamp']);
  const file = join(cwd, 'devices', 'dev-lamp.yaml');
  const body = (await readFile(file, 'utf8')).split('\n').slice(1).join('\n');
  await writeFile(file, `---\n${body}`);
  const result = await run(['sync', 'pull']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await readFile(file, 'utf8'), `${lampHeader}\n---\n${body}`);
});
