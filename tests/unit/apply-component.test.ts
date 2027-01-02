import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseTar } from '../../src/ha/tar.ts';
import { remoteComponent, setup, tree, type FakeSsh } from './helpers.ts';

const componentSetup = () =>
  setup({ ssh: { target: 'root@host', install: 'docker', container: 'homeassistant' } });

/** A fake remote tree: answers manifests, exports, absorbs staged uploads, applies deletes. */
function remote(ssh: FakeSsh, files: Record<string, string> | null) {
  let live: Record<string, string> | null = files;
  ssh.respond = (command) => {
    if (command.includes('root %s')) {
      return live === null
        ? { code: 4, stdout: 'root /config\n' }
        : { stdout: `root /config\n${remoteComponent(live).manifestOut}` };
    }
    if (command.includes('rm -rf "$dir"')) {
      live = null;
      return {};
    }
    return {};
  };
  ssh.respondBytes = (command, input) => {
    if (command.includes('tar -cf -')) {
      return live === null ? { code: 4 } : { stdout: remoteComponent(live).archive };
    }
    if (command.includes('tar -xf -') && input !== undefined) {
      const next: Record<string, string> = {};
      for (const entry of parseTar(input)) {
        if (entry.path.startsWith('files/')) {
          next[entry.path.slice(6)] = Buffer.from(entry.bytes).toString('utf8');
        }
      }
      live = next;
      return {};
    }
    return {};
  };
}

describe('apply component', () => {
  const files = { 'manifest.json': '{"domain":"my_int"}', '__init__.py': 'x=1\n' };

  it('creates a component, verifying the uploaded manifest', async () => {
    const { run, ssh } = await componentSetup();
    remote(ssh, null);
    const dir = await tree(files);
    const result = await run(['apply', 'component', 'my_int', '--dir', dir]);
    assert.partialDeepStrictEqual(JSON.parse(result.stdout), {
      operation: 'create',
      kind: 'component',
      id: 'my_int',
      verified: true,
      restartRequired: true
    });
  });

  it('previews an update listing added, changed and removed files', async () => {
    const { run, ssh } = await componentSetup();
    remote(ssh, { 'manifest.json': '{"domain":"my_int"}', 'legacy.py': 'old\n' });
    const dir = await tree(files);
    const stale = await run([
      'apply',
      'component',
      'my_int',
      '--dir',
      dir,
      '--if-hash',
      '0'.repeat(64)
    ]);
    assert.match(stale.stderr, /^conflict:.*\nhint: .*--dir.*--dry-run/);
    const result = await run(['apply', 'component', 'my_int', '--dir', dir, '--dry-run']);
    const body = JSON.parse(result.stdout);
    assert.partialDeepStrictEqual(body, { operation: 'update', kind: 'component' });
    assert.partialDeepStrictEqual(body.diff, { added: ['__init__.py'], removed: ['legacy.py'] });
  });

  it('mirrors the local tree on update and noops when identical', async () => {
    const { run, ssh } = await componentSetup();
    remote(ssh, { 'manifest.json': '{"domain":"my_int"}', 'legacy.py': 'old\n' });
    const dir = await tree(files);
    const updated = await run(['apply', 'component', 'my_int', '--dir', dir]);
    assert.partialDeepStrictEqual(JSON.parse(updated.stdout), {
      operation: 'update',
      restartRequired: true
    });
    const again = await run(['apply', 'component', 'my_int', '--dir', dir]);
    assert.partialDeepStrictEqual(JSON.parse(again.stdout), { operation: 'noop', verified: true });
  });

  it('deletes the component, refusing while an integration entry uses it', async () => {
    const { run, ssh, store } = await componentSetup();
    store.entries.push({ entry_id: 'e9', domain: 'my_int', title: 'Mine', state: 'loaded' });
    remote(ssh, files);
    const refused = await run(['delete', 'component', 'my_int']);
    assert.ok(refused.stderr.includes('conflict'), refused.stderr);
    assert.ok(refused.stderr.includes('my_int'), refused.stderr);
    store.entries.splice(
      store.entries.findIndex((e) => e['entry_id'] === 'e9'),
      1
    );
    const preview = await run(['delete', 'component', 'my_int', '--dry-run', '--references']);
    assert.partialDeepStrictEqual(preview.json(), {
      impact: {
        targets: [],
        coverage: {
          complete: false,
          skipped: [{ kind: 'component', reason: 'unresolved_identity' }]
        }
      }
    });
    const deleted = await run(['delete', 'component', 'my_int']);
    assert.partialDeepStrictEqual(JSON.parse(deleted.stdout), {
      operation: 'delete',
      restartRequired: true,
      verified: true
    });
  });

  it('fails with ssh_not_configured when the context has no ssh', async () => {
    const { run, ha } = await setup();
    const dir = await tree(files);
    const result = await run(['apply', 'component', 'my_int', '--dir', dir]);
    assert.ok(result.stderr.includes('ssh_not_configured'), result.stderr);
    assert.deepEqual(ha.urls, []);
  });

  it('fails with ha_error when the transfer fails', async () => {
    const { run, ssh } = await componentSetup();
    remote(ssh, { 'manifest.json': '{"domain":"my_int"}', 'legacy.py': 'old\n' });
    const inner = ssh.respondBytes;
    ssh.respondBytes = (command, input) =>
      command.includes('tar -xf -') ? { code: 5, stderr: 'disk full' } : inner(command, input);
    const dir = await tree(files);
    const result = await run(['apply', 'component', 'my_int', '--dir', dir]);
    assert.ok(result.stderr.includes('ha_error'), result.stderr);
    assert.ok(result.stderr.includes('Re-running the same apply completes it.'), result.stderr);
  });
});
