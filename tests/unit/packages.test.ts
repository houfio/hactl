import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { sha256 } from '../../src/core/util.ts';
import { runTool } from '../../src/ha/run.ts';
import type { ConfigScope } from '../../src/ha/ssh.ts';
import { tempDir } from '../temp-dir.ts';
import { setup, tree } from './helpers.ts';

const include = 'homeassistant:\n  packages: !include_dir_named packages\n';
const source = '# Kitchen\r\ninput_boolean:\r\n  guest:\r\n    name: !secret guest_name';

async function fixture(ssh: ConfigScope = { target: 'lab', install: 'haos' }, config?: string) {
  const env = await setup({ ssh });
  const root = await tree(
    config === undefined
      ? { 'configuration.yaml': include, 'packages/heating.yaml': source }
      : { 'configuration.yaml': config }
  );
  const folder = join(root, 'packages');
  const file = join(folder, 'heating.yaml');
  const cwd = await tempDir();
  const calls: string[] = [];
  // Run the actual remote shell against an isolated config directory.
  env.ssh.run = async (_, command, input) => {
    calls.push(command);
    const script = command
      .replace(/^docker exec -i 'core' /, '')
      .replace('realpath /config', 'realpath "$TEST_ROOT"');
    assert.ok(script.startsWith('sh -c ') && script.includes('$TEST_ROOT'));
    return runTool('/bin/sh', ['-c', script], { ...process.env, TEST_ROOT: root }, input);
  };
  const run = (args: string[], stdin?: string) => env.run(args, stdin, { cwd });
  return { ...env, run, root, folder, file, cwd, calls };
}

const init = ['init', 'packages'];
test('read-only allows SSH inspection and package initialization previews', async () => {
  const { run, root } = await fixture(undefined, 'default_config:\n');
  const updated = await run(['context', 'set', 'home', '--mode', 'read-only']);
  assert.equal(updated.exitCode, 0, updated.stderr);
  const preview = await run([...init, '--dry-run']);
  assert.equal(preview.exitCode, 0, preview.stderr);
  assert.deepEqual(preview.json(), { operation: 'init', createDirectory: true, addInclude: true });
  assert.deepEqual(await readdir(root), ['configuration.yaml']);
});

test('package consumers distinguish missing IDs from pending package entities', async () => {
  const { run, cwd } = await fixture();
  await mkdir(join(cwd, 'packages'));
  await writeFile(
    join(cwd, 'packages/new_package.yaml'),
    `template:
  - sensor:
      - name: Removed
        state: "1"
      - default_entity_id: sensor.pending
        state: "2"
input_boolean:
  future: {}
automation:
  - triggers:
      - trigger: state
        entity_id: [input_boolean.future, input_boolean.removed, sensor.pending, sensor.removed]
    actions: []
`
  );
  const result = await run(['check', '--workspace', '--references']);
  assert.equal(result.exitCode, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(
    report.issues.map((row: { target: { id: string } }) => row.target.id),
    ['input_boolean.removed', 'sensor.removed']
  );
  assert.deepEqual(
    report.deferred.flatMap((row: { reason: string; target: { id: string } }) =>
      row.reason === 'package_activation' ? [row.target.id] : []
    ),
    ['input_boolean.future', 'sensor.pending']
  );
});
test('removing a package drops its own consumers without predicting activated entities', async () => {
  const { run, file } = await fixture();
  await writeFile(
    file,
    `template:\n  - sensor:\n      - name: Synthetic\n        state: "{{ states(dynamic) }}"\n`
  );
  const preview = await run(['delete', 'package', 'heating', '--dry-run', '--references']);
  assert.partialDeepStrictEqual(preview.json(), {
    impact: {
      targets: [],
      coverage: {
        complete: false,
        unresolvedTemplates: 0,
        skipped: [{ kind: 'package', reason: 'unresolved_identity' }]
      }
    }
  });
});
test('strict workspace checks report package activation without claiming it ran', async () => {
  const { run, cwd } = await fixture();
  await mkdir(join(cwd, 'packages'));
  await writeFile(join(cwd, 'packages/new_package.yaml'), source);
  const result = await run(['check', '--workspace', '--strict']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.partialDeepStrictEqual(result.json(), {
    valid: true,
    checked: 1,
    issues: [],
    deferred: [{ check: 'package_activation', reason: 'requires_deployment' }]
  });
  assert.deepEqual(await readdir(cwd), ['packages']);
});
test('reverse lookup reads packages only for deployed references and fails closed on SSH errors', async () => {
  const { file, run, ssh, calls } = await fixture();
  await writeFile(
    file,
    `template:
  - sensor:
      - state: >
          {{ states('sensor.source')
             | float }}
`
  );
  const args = ['related', 'entity', 'sensor.source', '--references'];
  assert.partialDeepStrictEqual((await run(args)).json(), {
    references: [
      {
        kind: 'package',
        id: 'heating',
        file: 'packages/heating.yaml',
        path: 'template[0].sensor[0].state',
        line: 4,
        function: 'states',
        evidence: 'template'
      }
    ],
    coverage: { complete: true }
  });
  const before = calls.length;
  assert.equal(before, 3);
  await run(['search', 'sensor.source', '--config']);
  assert.equal(calls.length, before);
  ssh.run = async () => ({ code: 5, stdout: Buffer.alloc(0), stderr: '' });
  const failed = await run(args);
  assert.equal(failed.stdout, '');
  assert.match(failed.stderr, /^ha_error/);
  const unsupported = await fixture(undefined, 'default_config:\n');
  assert.partialDeepStrictEqual((await unsupported.run(args)).json(), {
    coverage: { complete: false, skipped: [{ reason: 'unsupported_layout' }] }
  });
});
test('package scans reuse the layout digest but reject drift before a later load', async () => {
  const { root, folder, ssh, run, calls } = await fixture();
  await writeFile(
    join(folder, 'cooling.yaml'),
    `template:\n  - sensor:\n      - state: "{{ states('sensor.outside') }}"\n`
  );
  const args = ['related', 'entity', 'sensor.outside', '--references'];
  assert.partialDeepStrictEqual((await run(args)).json(), { references: [{ id: 'cooling' }] });
  assert.equal(calls.length, 4);
  const execute = ssh.run;
  calls.length = 0;
  ssh.run = async (target, cmd, input) => {
    if (calls.length === 3)
      await writeFile(join(root, 'configuration.yaml'), include + '# changed\n');
    return execute(target, cmd, input);
  };
  const failed = await run(args);
  assert.equal(failed.stdout, '');
  assert.match(failed.stderr, /^conflict: Package or configuration changed/);
});

test('init preserves existing YAML, backs up once, and does not contact the runtime', async () => {
  const line = 'packages: !include_dir_named packages';
  await Promise.all(
    [
      ['default_config:\n', include + 'default_config:\n'],
      [
        '# before\r\nhomeassistant: # keep\r\n    name: !secret private_value',
        `# before\r\nhomeassistant: # keep\r\n    ${line}\r\n    name: !secret private_value`
      ],
      ['homeassistant: # empty\nother: true', `homeassistant: # empty\n  ${line}\nother: true`],
      ['homeassistant: {}', `homeassistant: {${line}}`],
      ['# empty', `# empty\n${include}`],
      ['', include]
    ].map(async ([before, after]) => {
      const { run, root, ha } = await fixture(undefined, before);
      const config = join(root, 'configuration.yaml');
      const preview = await run([...init, '--dry-run']);
      assert.equal(preview.stderr, '');
      assert.deepEqual(preview.json(), {
        operation: 'init',
        createDirectory: true,
        addInclude: true
      });
      assert.deepEqual(await readdir(root), ['configuration.yaml']);
      const result = await run(init);
      assert.equal(result.stderr, '');
      const { backup } = JSON.parse(result.stdout);
      assert.match(backup, /^configuration\.yaml\.hactl-backup-/);
      assert.equal(await readFile(join(root, backup), 'utf8'), before);
      assert.equal((await stat(join(root, backup))).mode & 0o077, 0);
      assert.equal(await readFile(config, 'utf8'), after);
      assert.deepEqual((await run(init)).json(), {
        operation: 'noop',
        createDirectory: false,
        addInclude: false
      });
      assert.equal((await readdir(root)).length, 3);
      assert.deepEqual(ha.urls, []);
    })
  );
});

test('init adds only missing pieces, never silently enables packages on apply', async () => {
  const { run, root } = await fixture(undefined, include);
  assert.match(
    (await run(['apply', 'package', 'heating', '--file', '-'], source)).stderr,
    /^config_error:/
  );
  assert.deepEqual(await readdir(root), ['configuration.yaml']);
  assert.deepEqual((await run(init)).json(), {
    operation: 'init',
    createDirectory: true,
    addInclude: false,
    verified: true,
    restartRequired: true
  });
  assert.deepEqual((await readdir(root)).sort(), ['configuration.yaml', 'packages']);
  const other = await fixture();
  await writeFile(join(other.root, 'configuration.yaml'), 'default_config:\n');
  assert.partialDeepStrictEqual((await other.run(init)).json(), {
    createDirectory: false,
    addInclude: true
  });
  assert.equal(await readFile(other.file, 'utf8'), source);
});

test('init refuses conflicting layouts and late edits', async () => {
  await Promise.all(
    [
      'homeassistant: !include other.yaml',
      include + include,
      include.replace('dir_named', 'dir_merge_named'),
      'homeassistant: &shared\n  name: Home\nother: *shared',
      'homeassistant: ['
    ].map(async (config) => {
      const { run, root } = await fixture(undefined, config);
      assert.match((await run(init)).stderr, /^config_error:/);
      assert.deepEqual(await readdir(root), ['configuration.yaml']);
      assert.equal(await readFile(join(root, 'configuration.yaml'), 'utf8'), config);
    })
  );
  const { run, root, ssh } = await fixture(undefined, 'default_config:\n');
  const execute = ssh.run;
  const file = join(root, 'configuration.yaml');
  ssh.run = async (target, command, input) => {
    if (input) await writeFile(file, 'default_config: # edited');
    return execute(target, command, input);
  };
  assert.match((await run(init)).stderr, /^conflict:/);
  assert.equal(await readFile(file, 'utf8'), 'default_config: # edited');
  assert.deepEqual(await readdir(root), ['configuration.yaml']);
});

test('package discovery resolves the config directory over SSH without opening HA', async () => {
  await Promise.all(
    (
      [
        { target: 'lab', install: 'haos' },
        { target: 'lab', install: 'docker', container: 'core' }
      ] as const
    ).map(async (scope) => {
      const { run, ha, calls } = await fixture(scope);
      const list = await run(['get', 'package']);
      assert.equal(list.stderr, '');
      assert.deepEqual(JSON.parse(list.stdout), [{ id: 'heating' }]);
      const detail = await run(['get', 'package', 'heating']);
      assert.deepEqual(JSON.parse(detail.stdout), {
        id: 'heating',
        path: 'packages/heating.yaml',
        size: Buffer.byteLength(source),
        hash: sha256(source)
      });
      assert.ok(
        calls.every((c) =>
          c.startsWith(scope.install === 'docker' ? "docker exec -i 'core' sh -c " : 'sh -c ')
        )
      );
      assert.deepEqual(ha.urls, []);
      assert.match((await run(['get', 'package', 'missing'])).stderr, /^not_found:/);
    })
  );
});

test('unsupported includes and ambiguous layouts fail closed without disclosing configuration', async () => {
  const { run, root, folder, file } = await fixture();
  const fail = async () => {
    const r = await run(['get', 'package', 'heating']);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /^config_error:.*\nhint: .*include_dir_named/);
    assert.doesNotMatch(r.stderr, /private_value/);
  };
  const config = join(root, 'configuration.yaml');
  await writeFile(
    config,
    include.replace('dir_named', 'dir_merge_named') + 'password: private_value'
  );
  await fail();
  await writeFile(config, include + include);
  await fail();
  await writeFile(config, include);
  await mkdir(join(folder, 'nested'));
  await writeFile(join(folder, 'nested', 'heating.yaml'), source);
  await fail();
  const other = await fixture();
  await symlink(file, join(other.folder, 'another.yaml'));
  assert.match((await other.run(['get', 'package'])).stderr, /^config_error:/);
});

test('invalid package names fail offline', async () => {
  const { run, ha, ssh } = await setup();
  await Promise.all(
    ['secrets', '../outside', 'a.yaml', 'bad-name', 'Bad', 'a__b'].map(async (id) => {
      assert.equal((await run(['get', 'package', id])).exitCode, 252);
    })
  );
  assert.deepEqual(ssh.calls, []);
  assert.deepEqual(ha.urls, []);
});

const apply = ['apply', 'package', 'heating', '--file', '-'];
const get = ['get', 'package', 'heating', '--source'];
const updated = source.replace('Kitchen', 'Café') + '\r\ntemplate: !include devices.yaml';

test('package source is byte-exact; previews are metadata only and never stage files', async () => {
  const { run, calls, folder } = await fixture();
  assert.equal((await run(get)).stdout, source);
  assert.partialDeepStrictEqual((await run([...apply, '--dry-run'], source)).json(), {
    operation: 'noop'
  });
  const preview = await run([...apply, '--dry-run'], updated);
  assert.equal(preview.stderr, '');
  assert.partialDeepStrictEqual(preview.json(), {
    diff: {
      live: { hash: sha256(source), size: Buffer.byteLength(source) },
      local: { hash: sha256(updated), size: Buffer.byteLength(updated) }
    }
  });
  assert.doesNotMatch(preview.stdout, /Kitchen|guest_name|devices.yaml/);
  assert.ok(calls.every((c) => !c.includes('mktemp')));
  const stale = await run([...apply, '--if-hash', '0'.repeat(64)], updated);
  assert.match(stale.stderr, /^conflict:/);
  const result = await run([...apply, '--if-hash', sha256(source)], updated);
  assert.equal(result.stderr, '');
  assert.partialDeepStrictEqual(result.json(), {
    verified: true,
    operation: 'update',
    hash: sha256(updated),
    restartRequired: true
  });
  assert.equal((await run(get)).stdout, updated);
  assert.deepEqual(await readdir(folder), ['heating.yaml']);
  const removed = await run(['delete', 'package', 'heating', '--if-hash', sha256(updated)]);
  assert.partialDeepStrictEqual(removed.json(), {
    verified: true,
    operation: 'delete',
    restartRequired: true
  });
  assert.deepEqual(await readdir(folder), []);
  assert.partialDeepStrictEqual((await run(apply, source)).json(), { operation: 'create' });
});

test('package syntax errors and export misuse are offline and do not echo source', async () => {
  const { run, ha, ssh } = await setup({ ssh: { target: 'lab', install: 'haos' } });
  await Promise.all(
    [
      'bad: [',
      'a: 1\na: 2',
      '[]',
      'a: !other private_value',
      'a: 1\n---\nb: 2',
      'a: *bad',
      'a: ' + 'x'.repeat(1048576)
    ].map(async (data) => {
      const result = await run(apply, data);
      assert.equal(result.exitCode, 252);
      assert.doesNotMatch(result.stderr, /private_value/);
    })
  );
  await Promise.all(
    [
      ['get', 'package', '--source'],
      [...get, '--limit', '1'],
      ['get', 'package', 'heating', '--config']
    ].map(async (args) => {
      assert.equal((await run(args)).exitCode, 252);
    })
  );
  assert.deepEqual(ssh.calls, []);
  assert.deepEqual(ha.urls, []);
});

test('package export fails closed rather than changing a token', async () => {
  const { run, file, ha } = await fixture();
  await writeFile(file, `name: ${ha.token}`);
  const result = await run(get);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^ha_error:/);
  assert.ok(!result.stderr.includes(ha.token));
});

test('transfer interruption and drift do not replace live source', async () => {
  const { run, ssh, file, folder } = await fixture();
  const execute = ssh.run;
  ssh.run = (target, cmd, input) => execute(target, cmd, input?.subarray(0, 8));
  assert.match((await run(apply, updated)).stderr, /^ha_error:/);
  assert.equal(await readFile(file, 'utf8'), source);
  assert.deepEqual(await readdir(folder), ['heating.yaml']);
  ssh.run = async (target, cmd, input) => {
    if (input) await writeFile(file, 'other: edit');
    return execute(target, cmd, input);
  };
  assert.match((await run(apply, updated)).stderr, /^conflict:/);
  assert.equal(await readFile(file, 'utf8'), 'other: edit');
  assert.deepEqual(await readdir(folder), ['heating.yaml']);
});

const pull = ['sync', 'pull', 'package', 'heating'];
const push = ['sync', 'push'];

test('package sync tracks exact source in v1, detects drift and forgets offline', async () => {
  const { run, cwd, file, calls } = await fixture();
  const local = join(cwd, 'packages/heating.yaml');
  const lock = join(cwd, 'hactl-lock.json');
  assert.equal((await run(pull)).stderr, '');
  assert.equal(await readFile(local, 'utf8'), source);
  const base = await readFile(lock, 'utf8');
  assert.deepEqual(JSON.parse(base), {
    version: 1,
    items: { package: { heating: { hash: sha256(source) } } }
  });
  await writeFile(local, source + '\r\n# local');
  assert.deepEqual((await run(['sync', 'status'])).json(), [
    { kind: 'package', id: 'heating', local: 'modified' }
  ]);
  await writeFile(file, source + '\n');
  assert.match((await run(push)).stderr, /^conflict:/);
  assert.equal(await readFile(lock, 'utf8'), base);
  assert.equal(await readFile(file, 'utf8'), source + '\n');
  await writeFile(file, source);
  assert.deepEqual((await run(push)).json(), [
    {
      kind: 'package',
      id: 'heating',
      operation: 'update',
      local: 'modified',
      restartRequired: true
    }
  ]);
  assert.equal(await readFile(file, 'utf8'), source + '\r\n# local');
  assert.deepEqual((await run(push)).json(), []);
  const count = calls.length;
  assert.equal((await run(['sync', 'forget', 'package', 'heating'])).stderr, '');
  assert.equal(calls.length, count);
  assert.deepEqual(await readdir(join(cwd, 'packages')), []);
  assert.equal(await readFile(file, 'utf8'), source + '\r\n# local');
});

test('package deployment is preflighted, ordered after storage writes and deleted first', async () => {
  const { run, cwd, store, ha, folder } = await fixture();
  await mkdir(join(cwd, 'packages'));
  await mkdir(join(cwd, 'helpers'));
  const local = join(cwd, 'packages/new_file.yaml');
  const helper = join(cwd, 'helpers/input_boolean.guest.yaml');
  await writeFile(helper, 'name: Guest');
  await writeFile(local, 'key: [');
  assert.match((await run(push)).stderr, /^config_error:/);
  assert.deepEqual(ha.urls, []);
  await writeFile(local, updated);
  const preview = await run([...push, '--dry-run']);
  assert.equal(preview.stderr, '');
  assert.doesNotMatch(preview.stdout, /guest_name|devices.yaml/);
  assert.equal(store.helpers.size, 0);
  assert.deepEqual(await readdir(folder), ['heating.yaml']);
  assert.deepEqual((await run(push)).json(), [
    { kind: 'helper', id: 'input_boolean.guest', operation: 'create', local: 'added' },
    { kind: 'package', id: 'new_file', operation: 'create', local: 'added', restartRequired: true }
  ]);
  await unlink(local);
  await unlink(helper);
  assert.deepEqual((await run(push)).json(), [
    {
      kind: 'package',
      id: 'new_file',
      operation: 'delete',
      local: 'deleted',
      restartRequired: true
    },
    { kind: 'helper', id: 'input_boolean.guest', operation: 'delete', local: 'deleted' }
  ]);
  assert.deepEqual(await readdir(folder), ['heating.yaml']);
});
