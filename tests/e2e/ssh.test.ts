import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { hactl, json, workspace } from './harness.ts';

test('packages and components deploy over SSH and load after a restart', async () => {
  const { cwd, sync, write } = await workspace();
  await hactl(['context', 'verify']);
  assert.equal((await json(['init', 'packages']))['restartRequired'], true);
  assert.equal((await json(['init', 'packages']))['operation'], 'noop');

  const source =
    '# Exact bytes matter\ne2e_probe:\ninput_boolean:\n  ssh_probe:\n    name: "SSH"\n';
  await write('packages/e2e_probe.yaml', source);
  await write(
    'custom_components/e2e_probe/manifest.json',
    JSON.stringify({
      domain: 'e2e_probe',
      name: 'Probe',
      version: '1.0.0',
      documentation: 'https://example.com',
      codeowners: [],
      requirements: [],
      dependencies: [],
      iot_class: 'calculated'
    })
  );
  await write(
    'custom_components/e2e_probe/__init__.py',
    `def setup(hass, config):
    hass.states.set("e2e_probe.loaded", "yes")
    return True
`
  );
  const pushed = await sync('push');
  assert.deepEqual(pushed.map(({ kind }) => kind).sort(), ['component', 'package']);
  assert.equal(await hactl(['get', 'package', 'e2e_probe', '--source']), source);
  // Not --strict: HA only finds a new component after a restart and warns until then.
  assert.equal((await json(['check']))['valid'], true);

  await json(['restart', '--timeout', '2m']);
  await json(['check', '--strict']);
  assert.equal((await json(['get', 'entity', 'e2e_probe.loaded']))['state'], 'yes');
  assert.equal((await json(['get', 'entity', 'input_boolean.ssh_probe']))['state'], 'off');

  await rm(join(cwd, 'packages'), { recursive: true });
  await rm(join(cwd, 'custom_components'), { recursive: true });
  await sync('pull', '--force');
  assert.equal(await readFile(join(cwd, 'packages/e2e_probe.yaml'), 'utf8'), source);
  assert.deepEqual(await sync('status'), []);
});
