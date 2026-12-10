import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  link,
  lstat,
  mkdir,
  readFile,
  readdir,
  stat,
  symlink,
  truncate,
  writeFile
} from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  componentScope,
  localManifest,
  manifestHash,
  maxComponentBytes,
  maxComponentDepth,
  maxComponentFiles,
  remoteCommand,
  remoteManifest
} from '../src/components.ts';
import { writeBackup, type ComponentBackup } from '../src/config-store.ts';
import type { ContextDefinition } from '../src/contexts.ts';
import { HaError, SshFailedError, SshNotConfiguredError, UsageError } from '../src/errors.ts';
import { parseTar, tarBytes } from '../src/tar.ts';
import { FakeKeychain, FakeSsh, hactl, tempDir } from './helpers.ts';

const haosContext: ContextDefinition = {
  name: 'home-a',
  url: 'https://a.example',
  install: { type: 'haos' },
  ssh: 'lex@ha',
  components: ['my_int', 'other_one']
};

const dockerContext: ContextDefinition = {
  name: 'home-b',
  url: 'https://b.example',
  install: { type: 'docker', container: 'ha' },
  ssh: 'lex@host',
  components: ['my_int']
};

test('a context without ssh fails with ssh_not_configured before any remote call', async () => {
  const ssh = new FakeSsh();
  assert.throws(
    () =>
      componentScope(
        {
          name: 'home-a',
          url: 'https://a.example',
          install: { type: 'haos' },
          components: ['my_int']
        },
        'my_int'
      ),
    (error: unknown) => {
      assert.ok(error instanceof SshNotConfiguredError);
      assert.match(error.hint ?? '', /hactl ctx set home-a --ssh/);
      return true;
    }
  );
  assert.equal(ssh.calls.length, 0);
});

test('a domain missing from the allowlist fails with usage_error before any remote call', async () => {
  const ssh = new FakeSsh();
  assert.throws(
    () => componentScope(haosContext, 'sneaky'),
    (error: unknown) => {
      assert.ok(error instanceof UsageError);
      assert.match(error.message, /"sneaky"/);
      assert.match(error.hint ?? '', /hactl ctx set home-a --component sneaky/);
      return true;
    }
  );
  assert.equal(ssh.calls.length, 0);
});

test('the remote script runs under sh -c on haos and docker exec -i on docker', () => {
  assert.equal(remoteCommand(componentScope(haosContext, 'my_int'), 'echo hi'), `sh -c 'echo hi'`);
  assert.equal(
    remoteCommand(componentScope(dockerContext, 'my_int'), "it's"),
    `docker exec -i 'ha' sh -c 'it'\\''s'`
  );
});

test('remote manifest makes one ssh call', async () => {
  const ssh = new FakeSsh();
  ssh.respond = () => ({ code: 4 });
  await remoteManifest(ssh.run, componentScope(dockerContext, 'my_int'), 'my_int');
  assert.equal(ssh.calls.length, 1);
  const command = ssh.calls[0]?.command ?? '';
  assert.match(command, /^docker exec -i 'ha' sh -c '/);
  assert.match(command, /realpath \/config/);
  assert.match(command, /custom_components/);
  assert.match(command, /__pycache__/);
});

test('a confirmed-absent exit returns an absent manifest', async () => {
  const ssh = new FakeSsh();
  ssh.respond = () => ({ code: 4 });
  assert.deepEqual(await remoteManifest(ssh.run, componentScope(haosContext, 'my_int'), 'my_int'), {
    absent: true
  });
});

for (const [code, pattern] of [
  [3, /symlink or not a directory/],
  [6, /symlink or special file/],
  [7, /hard-linked file/],
  [8, /control character/],
  [9, /more than 2000 files/],
  [10, /deeper than 16 levels/],
  [11, /more than 64 MiB/]
] as const) {
  test(`remote exit ${code} refuses with ha_error`, async () => {
    const ssh = new FakeSsh();
    ssh.respond = () => ({ code });
    await assert.rejects(
      remoteManifest(ssh.run, componentScope(dockerContext, 'my_int'), 'my_int'),
      (error: unknown) => {
        assert.ok(error instanceof HaError);
        assert.match(error.message, new RegExp(`custom_components/my_int on lex@host`));
        assert.match(error.message, pattern);
        return true;
      }
    );
  });
}

test('an unreadable path is unavailable, not absent', async () => {
  const ssh = new FakeSsh();
  ssh.respond = () => ({ code: 5, stderr: 'permission denied\n' });
  await assert.rejects(
    remoteManifest(ssh.run, componentScope(dockerContext, 'my_int'), 'my_int'),
    (error: unknown) => {
      assert.ok(error instanceof HaError);
      assert.match(error.message, /could not inspect.*permission denied/);
      return true;
    }
  );
});

test('ssh itself failing raises ssh_failed', async () => {
  const ssh = new FakeSsh();
  ssh.respond = () => ({ code: 255, stderr: 'Host key verification failed.\n' });
  await assert.rejects(
    remoteManifest(ssh.run, componentScope(haosContext, 'my_int'), 'my_int'),
    SshFailedError
  );
});

test('manifest lines parse into sorted files with a deterministic hash', async () => {
  const hashA = 'a'.repeat(64);
  const hashB = 'b'.repeat(64);
  const ssh = new FakeSsh();
  ssh.respond = () => ({ stdout: `${hashB} 3 sub/z.py\n${hashA} 1 a.py\n` });
  const manifest = await remoteManifest(ssh.run, componentScope(dockerContext, 'my_int'), 'my_int');
  assert.deepEqual(manifest, {
    absent: false,
    hash: manifestHash([
      { path: 'a.py', size: 1, sha256: hashA },
      { path: 'sub/z.py', size: 3, sha256: hashB }
    ]),
    files: [
      { path: 'a.py', size: 1, sha256: hashA },
      { path: 'sub/z.py', size: 3, sha256: hashB }
    ]
  });
});

test('unexpected remote output fails with ha_error', async () => {
  const ssh = new FakeSsh();
  ssh.respond = () => ({ stdout: `not-a-hash 1 a.py\n` });
  await assert.rejects(
    remoteManifest(ssh.run, componentScope(dockerContext, 'my_int'), 'my_int'),
    (error: unknown) => {
      assert.ok(error instanceof HaError);
      assert.match(error.message, /unexpected output/);
      return true;
    }
  );
});

test('a manifest line escaping the tree fails with ha_error', async () => {
  const ssh = new FakeSsh();
  ssh.respond = () => ({ stdout: `${'a'.repeat(64)} 1 ../x.py\n` });
  await assert.rejects(
    remoteManifest(ssh.run, componentScope(dockerContext, 'my_int'), 'my_int'),
    HaError
  );
});

test('the manifest hash is a sha256 of the sorted digest lines', () => {
  const hash = 'a'.repeat(64);
  assert.equal(
    manifestHash([{ path: 'x', size: 9, sha256: hash }]),
    '10048beccb6b9ce7f26aca19c98c87034cf9d1df5aecb01c1b2b775b1a966b65'
  );
  assert.equal(manifestHash([]), createHash('sha256').update('').digest('hex'));
});

test('paths sort by UTF-8 byte order, not code-unit order', () => {
  const files = [
    { path: '𐀀', size: 0, sha256: 'a'.repeat(64) },
    { path: '', size: 0, sha256: 'b'.repeat(64) }
  ];
  const sorted = [...files].sort((a, b) =>
    Buffer.compare(Buffer.from(a.path), Buffer.from(b.path))
  );
  assert.deepEqual(
    sorted.map((file) => file.path),
    ['', '𐀀']
  );
  // Equal sets in either input order produce the same hash.
  assert.equal(manifestHash(files), manifestHash([...files].reverse()));
});

async function tree(files: Record<string, string>) {
  const root = await tempDir();
  await Promise.all(
    Object.entries(files).map(async ([path, content]) => {
      const full = join(root, path);
      await mkdir(join(full, '..'), { recursive: true });
      await writeFile(full, content);
    })
  );
  return root;
}

const sha256 = (content: string) => createHash('sha256').update(content).digest('hex');

test('a local tree reads as a sorted manifest, skipping caches', async () => {
  const root = await tree({
    'b/two.py': '2',
    'a.py': 'x',
    '__pycache__/a.cpython-313.pyc': 'cache',
    'loose.pyc': 'cache',
    'sub/__pycache__/b.pyc': 'cache'
  });
  const manifest = await localManifest(root);
  assert.deepEqual(manifest, {
    absent: false,
    hash: manifestHash([
      { path: 'a.py', size: 1, sha256: sha256('x') },
      { path: 'b/two.py', size: 1, sha256: sha256('2') }
    ]),
    files: [
      { path: 'a.py', size: 1, sha256: sha256('x') },
      { path: 'b/two.py', size: 1, sha256: sha256('2') }
    ]
  });
});

test('a missing local tree is absent', async () => {
  assert.deepEqual(await localManifest(join(await tempDir(), 'nope')), { absent: true });
});

test('an empty local tree hashes the empty input', async () => {
  const manifest = await localManifest(await tempDir());
  assert.deepEqual(manifest, {
    absent: false,
    hash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    files: []
  });
});

test('a symlinked source root is refused', async () => {
  const root = await tree({ 'a.py': 'x' });
  const linkPath = join(await tempDir(), 'link');
  await symlink(root, linkPath);
  await assert.rejects(localManifest(linkPath), UsageError);
});

test('a non-directory source root is refused', async () => {
  const root = await tempDir();
  await writeFile(join(root, 'file'), 'x');
  await assert.rejects(localManifest(join(root, 'file')), UsageError);
});

test('a symlink inside the source tree is refused', async () => {
  const root = await tree({ 'a.py': 'x' });
  await symlink('/etc/hostname', join(root, 'evil.py'));
  await assert.rejects(
    localManifest(root),
    (error: unknown) => error instanceof UsageError && /symlink.*evil\.py/.test(error.message)
  );
});

test('a hard-linked file in the source tree is refused', async () => {
  const root = await tree({ 'a.py': 'x' });
  await link(join(root, 'a.py'), join(root, 'hard.py'));
  await assert.rejects(localManifest(root), /hard-linked file/);
});

test('a special file in the source tree is refused', async () => {
  const root = await tree({ 'a.py': 'x' });
  execFileSync('mkfifo', [join(root, 'pipe')]);
  await assert.rejects(localManifest(root), /special file/);
});

test('a control character in a name is refused', async () => {
  const root = await tree({ 'a.py': 'x' });
  await writeFile(join(root, 'bad\tname.py'), 'x');
  await assert.rejects(localManifest(root), /control character/);
});

test('a tree over the file-count bound is refused', async () => {
  const root = await tempDir();
  await Promise.all(
    Array.from({ length: maxComponentFiles + 1 }, (_, i) => writeFile(join(root, `f${i}.py`), 'x'))
  );
  await assert.rejects(localManifest(root), /more than 2000 files/);
});

test('a tree over the byte bound is refused without reading it', async () => {
  const root = await tree({ 'big.py': 'x' });
  await truncate(join(root, 'big.py'), maxComponentBytes + 1);
  await assert.rejects(localManifest(root), /more than 64 MiB/);
});

test('a tree over the depth bound is refused', async () => {
  const root = await tempDir();
  const deep = join(root, ...Array.from({ length: maxComponentDepth }, (_, i) => `d${i}`));
  await mkdir(deep, { recursive: true });
  await writeFile(join(deep, 'deep.py'), 'x');
  await assert.rejects(localManifest(root), /deeper than 16 levels/);
});

test('a file exactly at the depth bound is allowed', async () => {
  const root = await tempDir();
  const deep = join(root, ...Array.from({ length: maxComponentDepth - 1 }, (_, i) => `d${i}`));
  await mkdir(deep, { recursive: true });
  await writeFile(join(deep, 'deep.py'), 'x');
  const manifest = await localManifest(root);
  assert.equal(manifest.absent, false);
});

test('the read script confirms absence only via a searchable ancestor', async () => {
  const ssh = new FakeSsh();
  ssh.respond = () => ({ code: 4 });
  await remoteManifest(ssh.run, componentScope(haosContext, 'my_int'), 'my_int');
  const command = ssh.calls[0]?.command ?? '';
  assert.match(command, /anc=\$base/);
  assert.match(command, /\[ -d "\$anc" \] && \[ -x "\$anc" \]/);
});

/** A home dir whose active context `home` allows my_int and carries the token `token-value`. */
async function setup() {
  const home = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, 'contexts.json'),
    JSON.stringify({
      contexts: [
        {
          name: 'home',
          url: 'https://ha.example',
          install: { type: 'docker', container: 'ha' },
          ssh: 'lex@host',
          components: ['my_int', 'other_one']
        }
      ]
    })
  );
  await writeFile(join(folder, 'config.json'), JSON.stringify({ context: 'home' }));
  const state = await tempDir();
  const keychain = new FakeKeychain();
  keychain.tokens.set('home', 'token-value');
  const ssh = new FakeSsh();
  const run = (args: readonly string[], now?: Date) =>
    hactl(args, {
      home,
      keychain,
      ssh,
      env: { XDG_STATE_HOME: state },
      ...(now === undefined ? {} : { now })
    });
  return { run, ssh, home, state };
}

interface RemoteComponent {
  readonly hash: string;
  readonly manifestOut: string;
  readonly archive: Buffer;
}

function remoteComponent(files: Record<string, string>): RemoteComponent {
  const records = Object.entries(files).map(([path, content]) => ({
    path,
    size: Buffer.byteLength(content),
    sha256: sha256(content)
  }));
  return {
    hash: manifestHash(records),
    manifestOut: `${records.map((r) => `${r.sha256} ${r.size} ${r.path}`).join('\n')}\n`,
    archive: tarBytes(
      Object.entries(files).map(([path, content]) => ({ path, bytes: Buffer.from(content) }))
    )
  };
}

/** Answers the manifest calls (text ssh) from the queue; a code-4 partial answers as absent. */
const answerManifests = (
  ssh: FakeSsh,
  ...answers: Partial<{ code: number; stdout: string; stderr: string }>[]
) => {
  const queue = [...answers];
  ssh.respond = () => queue.shift() ?? {};
};

test('pull --dry-run prints the manifest and transfers nothing', async () => {
  const { run, ssh } = await setup();
  const live = remoteComponent({ 'a.py': 'x', 'sub/b.py': 'yy' });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  const result = await run(['components', 'pull', 'my_int', '--dry-run']);
  assert.equal(result.exitCode, 0, result.stderr);
  const json = result.json() as { domain: string; hash: string; files: { path: string }[] };
  assert.equal(json.domain, 'my_int');
  assert.equal(json.hash, live.hash);
  assert.deepEqual(
    json.files.map((file) => file.path),
    ['a.py', 'sub/b.py']
  );
  assert.equal(ssh.calls.length, 1);
});

test('pull writes the tree into a new --out directory', async () => {
  const { run, ssh, home } = await setup();
  const live = remoteComponent({ 'a.py': 'x', 'sub/b.py': 'yy' });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  const out = join(home, 'exported');
  const result = await run(['components', 'pull', 'my_int', '--out', out]);
  assert.equal(result.exitCode, 0, result.stderr);
  const json = result.json() as { out: string; hash: string; files: number };
  assert.equal(json.out, out);
  assert.equal(json.hash, live.hash);
  assert.equal(json.files, 2);
  assert.equal(await readFile(join(out, 'a.py'), 'utf8'), 'x');
  assert.equal(await readFile(join(out, 'sub', 'b.py'), 'utf8'), 'yy');
});

test('pull requires --out unless --dry-run, before any remote call', async () => {
  const { run, ssh } = await setup();
  const result = await run(['components', 'pull', 'my_int']);
  assert.equal(result.exitCode & 0xff, 252);
  assert.match(result.stderr, /usage_error.*--out/);
  assert.equal(ssh.calls.length, 0);
});

test('pull refuses an existing --out path before any remote call', async () => {
  const { run, ssh, home } = await setup();
  const out = join(home, 'taken');
  await mkdir(out, { recursive: true });
  const result = await run(['components', 'pull', 'my_int', '--out', out]);
  assert.equal(result.exitCode & 0xff, 252);
  assert.match(result.stderr, /usage_error.*already exists/);
  assert.equal(ssh.calls.length, 0);
});

test('pull fails not_found on an absent component', async () => {
  const { run, ssh } = await setup();
  answerManifests(ssh, { code: 4 });
  const result = await run(['components', 'pull', 'my_int', '--out', join(await tempDir(), 'out')]);
  assert.match(result.stderr, /^not_found/);
});

test('pull fails on a truncated archive and leaves no output directory', async () => {
  const { run, ssh, home } = await setup();
  const live = remoteComponent({ 'big.py': 'x'.repeat(2000) });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  ssh.respondBytes = () => ({ code: 0, stdout: live.archive.subarray(0, 700) });
  const out = join(home, 'exported');
  const result = await run(['components', 'pull', 'my_int', '--out', out]);
  assert.match(result.stderr, /^ha_error/);
  await assert.rejects(lstat(out));
});

test('pull fails ssh_failed when the transfer connection dies', async () => {
  const { run, ssh, home } = await setup();
  const live = remoteComponent({ 'a.py': 'x' });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  ssh.respondBytes = () => ({ code: 255, stderr: 'kex_exchange_identification\n' });
  const result = await run(['components', 'pull', 'my_int', '--out', join(home, 'exported')]);
  assert.match(result.stderr, /^ssh_failed/);
});

test('pull refuses when the live tree changed during export', async () => {
  const { run, ssh, home } = await setup();
  const live = remoteComponent({ 'a.py': 'x' });
  const drifted = remoteComponent({ 'a.py': 'x', 'new.py': 'n' });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  ssh.respondBytes = () => ({ code: 0, stdout: drifted.archive });
  const out = join(home, 'exported');
  const result = await run(['components', 'pull', 'my_int', '--out', out]);
  assert.match(result.stderr, /ha_error.*changed during export/);
  await assert.rejects(lstat(out));
});

test('pull refuses bytes that contain the context token', async () => {
  const { run, ssh, home } = await setup();
  const live = remoteComponent({ 'a.py': 'x = 1\nconst t = "token-value"' });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  const result = await run(['components', 'pull', 'my_int', '--out', join(home, 'exported')]);
  assert.match(
    result.stderr,
    /^conflict.*deployable export of custom_components\/my_int\/a\.py: line 2 \(the context token\)/
  );
  assert.doesNotMatch(result.stderr, /token-value/);
  await assert.rejects(lstat(join(home, 'exported')));
});

test('pull refuses bytes that contain a redaction placeholder', async () => {
  const { run, ssh, home } = await setup();
  const live = remoteComponent({ 'a.py': 'password: REDACTED' });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  const result = await run(['components', 'pull', 'my_int', '--out', join(home, 'exported')]);
  assert.match(
    result.stderr,
    /deployable export of custom_components\/my_int\/a\.py: line 1 \(redaction placeholder\)/
  );
});

test('pull refuses a path that redaction would change on a real export', async () => {
  const { run, ssh, home } = await setup();
  const live = remoteComponent({ 'token-value/x.py': 'x' });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  const result = await run(['components', 'pull', 'my_int', '--out', join(home, 'exported')]);
  assert.match(
    result.stderr,
    /deployable export of custom_components\/my_int: path "REDACTED\/x\.py" \(the context token\)/
  );
  assert.doesNotMatch(result.stderr, /token-value/);
  assert.equal(ssh.calls.length, 1);
});

test('pull --dry-run prints token-bearing paths redacted', async () => {
  const { run, ssh } = await setup();
  const live = remoteComponent({ 'token-value/x.py': 'x', 'a.py': 'y' });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  const result = await run(['components', 'pull', 'my_int', '--dry-run']);
  assert.equal(result.exitCode, 0, result.stderr);
  const json = result.json() as { files: { path: string }[] };
  assert.deepEqual(
    json.files.map((file) => file.path),
    ['a.py', 'REDACTED/x.py']
  );
});

test('push --dry-run shows the diff and transfers nothing', async () => {
  const { run, ssh } = await setup();
  const source = await tree({
    'a.py': 'new',
    'b.py': 'added',
    'same.py': 's',
    '__pycache__/same.pyc': 'cache'
  });
  const live = remoteComponent({ 'a.py': 'old', 'same.py': 's' });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  const result = await run(['components', 'push', 'my_int', '--from', source, '--dry-run']);
  assert.equal(result.exitCode, 0, result.stderr);
  const json = result.json() as {
    live: { absent: boolean; hash: string };
    hash: string;
    added: string[];
    changed: string[];
    unchanged: number;
  };
  assert.deepEqual(json.live, { absent: false, hash: live.hash });
  assert.deepEqual(json.added, ['b.py']);
  assert.deepEqual(json.changed, ['a.py']);
  assert.equal(json.unchanged, 1);
  assert.equal(ssh.calls.length, 1);
});

test('push requires a guard outside --dry-run', async () => {
  const { run } = await setup();
  const source = await tree({ 'a.py': 'x' });
  const result = await run(['components', 'push', 'my_int', '--from', source]);
  assert.equal(result.exitCode & 0xff, 252);
  assert.match(result.stderr, /--if-hash.*--if-absent/);
});

test('push refuses combining --if-hash and --if-absent', async () => {
  const { run } = await setup();
  const source = await tree({ 'a.py': 'x' });
  const result = await run([
    'components',
    'push',
    'my_int',
    '--from',
    source,
    '--if-hash',
    'a'.repeat(64),
    '--if-absent'
  ]);
  assert.match(result.stderr, /usage_error.*cannot be combined/);
});

test('push refuses a stale --if-hash', async () => {
  const { run, ssh } = await setup();
  const source = await tree({ 'a.py': 'x' });
  const live = remoteComponent({ 'a.py': 'old' });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  const result = await run([
    'components',
    'push',
    'my_int',
    '--from',
    source,
    '--if-hash',
    'f'.repeat(64)
  ]);
  assert.match(result.stderr, /^conflict.*changed since/);
});

test('push --if-absent refuses a present component', async () => {
  const { run, ssh } = await setup();
  const source = await tree({ 'a.py': 'x' });
  const live = remoteComponent({ 'a.py': 'x' });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  const result = await run(['components', 'push', 'my_int', '--from', source, '--if-absent']);
  assert.match(result.stderr, /^conflict.*already present/);
});

test('push --if-hash refuses an absent component', async () => {
  const { run, ssh } = await setup();
  const source = await tree({ 'a.py': 'x' });
  answerManifests(ssh, { code: 4 });
  const result = await run([
    'components',
    'push',
    'my_int',
    '--from',
    source,
    '--if-hash',
    'a'.repeat(64)
  ]);
  assert.match(result.stderr, /^conflict.*not present/);
});

test('push refuses live files missing from the source', async () => {
  const { run, ssh } = await setup();
  const source = await tree({ 'a.py': 'x' });
  const live = remoteComponent({ 'a.py': 'x', 'extra.py': 'e' });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  const result = await run([
    'components',
    'push',
    'my_int',
    '--from',
    source,
    '--if-hash',
    live.hash
  ]);
  assert.match(result.stderr, /^conflict.*extra\.py/);
  assert.match(result.stderr, /--remove-missing/);
  assert.equal(ssh.calls.length, 1);
});

test('push --dry-run --remove-missing lists the files it would remove', async () => {
  const { run, ssh } = await setup();
  const source = await tree({ 'a.py': 'x' });
  const live = remoteComponent({ 'a.py': 'x', 'legacy.py': 'gone' });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  const result = await run([
    'components',
    'push',
    'my_int',
    '--from',
    source,
    '--remove-missing',
    '--dry-run'
  ]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual((result.json() as { removed: string[] }).removed, ['legacy.py']);
  assert.equal(ssh.calls.length, 1);
});

test('push --remove-missing cannot combine with --if-absent or an empty source', async () => {
  const { run, ssh } = await setup();
  const source = await tree({ 'a.py': 'x' });
  const empty = await tree({});
  /* eslint-disable no-await-in-loop -- Each case is a separate refusal before connecting. */
  for (const args of [
    ['components', 'push', 'my_int', '--from', source, '--remove-missing', '--if-absent'],
    ['components', 'push', 'my_int', '--from', empty, '--remove-missing', '--dry-run']
  ]) {
    const result = await run(args);
    assert.match(result.stderr, /^usage_error:/, args.join(' '));
  }
  /* eslint-enable no-await-in-loop */
  assert.equal(ssh.calls.length, 0);
});

test('push --remove-missing removes omitted files after writing and backs them up', async () => {
  const { run, ssh, state } = await setup();
  const source = await tree({ 'a.py': 'new' });
  const live = remoteComponent({ 'a.py': 'old', 'legacy.py': 'gone' });
  const desired = remoteComponent({ 'a.py': 'new' });
  answerManifests(
    ssh,
    { code: 0, stdout: live.manifestOut },
    { code: 0, stdout: desired.manifestOut }
  );
  let uploaded: Buffer | undefined;
  ssh.respondBytes = (_command, input) => {
    if (input === undefined) return { code: 0, stdout: live.archive };
    uploaded = Buffer.from(input as Uint8Array);
    return { code: 0, stdout: Buffer.from('moved a.py\nremoved legacy.py\n') };
  };
  const result = await run([
    'components',
    'push',
    'my_int',
    '--from',
    source,
    '--remove-missing',
    '--if-hash',
    live.hash
  ]);
  assert.equal(result.exitCode, 0, result.stderr);
  const json = result.json() as { removed: string[]; backupId: string };
  assert.deepEqual(json.removed, ['legacy.py']);
  const sent = new Map(parseTar(uploaded!).map((entry) => [entry.path, entry.bytes]));
  assert.equal(sent.get('remove')?.toString('utf8'), 'legacy.py\n');
  assert.equal(sent.has('purge'), false);
  const saved = JSON.parse(
    await readFile(join(state, 'hactl', 'backups', `${json.backupId}.json`), 'utf8')
  ) as { files: { path: string; base64: string }[] };
  assert.deepEqual(saved.files.map((file) => file.path).sort(), ['a.py', 'legacy.py']);
});

test('push --remove-missing fails before writing when a removed file contains the token', async () => {
  const { run, ssh, state } = await setup();
  const source = await tree({ 'a.py': 'x' });
  const live = remoteComponent({ 'a.py': 'x', 'legacy.py': 'secret token-value inside' });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  const result = await run([
    'components',
    'push',
    'my_int',
    '--from',
    source,
    '--remove-missing',
    '--if-hash',
    live.hash
  ]);
  assert.match(result.stderr, /^ha_error.*active token/);
  assert.equal(
    ssh.calls.filter((call) => call.input !== undefined).length,
    0,
    'no write was dispatched'
  );
  await assert.rejects(readdir(join(state, 'hactl', 'backups')));
});

test('an interrupted removal classifies each removed file', async () => {
  const { run, ssh } = await setup();
  const source = await tree({ 'a.py': 'x' });
  const live = remoteComponent({ 'a.py': 'x', 'gone.py': 'g', 'still.py': 's', 'late.py': 'l' });
  // Read-back still lists still.py (printed but present) and late.py (never attempted).
  const back = remoteComponent({ 'a.py': 'x', 'still.py': 's', 'late.py': 'l' });
  answerManifests(
    ssh,
    { code: 0, stdout: live.manifestOut },
    { code: 0, stdout: back.manifestOut }
  );
  ssh.respondBytes = (_command, input) =>
    input === undefined
      ? { code: 0, stdout: live.archive }
      : { code: 255, stderr: 'lost', stdout: Buffer.from('removed gone.py\nremoved still.py\n') };
  const result = await run([
    'components',
    'push',
    'my_int',
    '--from',
    source,
    '--remove-missing',
    '--if-hash',
    live.hash
  ]);
  assert.match(result.stderr, /^ha_error.*did not verify/);
  assert.match(result.stderr, /Removed verified: gone\.py/);
  assert.match(result.stderr, /Removed unknown: still\.py/);
  assert.match(result.stderr, /Removed untouched: late\.py/);
});

test('rollback restores a file a --remove-missing push removed', async () => {
  const { run, ssh, state } = await setup();
  const live = remoteComponent({ 'a.py': 'x' });
  const restored = remoteComponent({ 'a.py': 'x', 'legacy.py': 'back' });
  const backup = await componentBackup(state, {
    files: [{ path: 'legacy.py', base64: b64('back') }]
  });
  answerManifests(
    ssh,
    { code: 0, stdout: live.manifestOut },
    { code: 0, stdout: restored.manifestOut }
  );
  let uploaded: Buffer | undefined;
  ssh.respondBytes = (_command, input) => {
    if (input === undefined) return { code: 0, stdout: live.archive };
    uploaded = Buffer.from(input as Uint8Array);
    return { code: 0, stdout: Buffer.from('moved legacy.py\n') };
  };
  const result = await run(['rollback', backup, '--if-hash', live.hash]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual((result.json() as { restored: string[] }).restored, ['legacy.py']);
  const sent = new Map(parseTar(uploaded!).map((entry) => [entry.path, entry.bytes]));
  assert.equal(sent.get('files/legacy.py')?.toString('utf8'), 'back');
});

test('a noop push writes nothing and saves no backup', async () => {
  const { run, ssh, state } = await setup();
  const source = await tree({ 'a.py': 'x' });
  const live = remoteComponent({ 'a.py': 'x' });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  const result = await run([
    'components',
    'push',
    'my_int',
    '--from',
    source,
    '--if-hash',
    live.hash
  ]);
  assert.equal(result.exitCode, 0, result.stderr);
  const json = result.json() as { restartRequired: boolean; added: string[]; changed: string[] };
  assert.equal(json.restartRequired, false);
  assert.deepEqual(json.added, []);
  assert.deepEqual(json.changed, []);
  assert.equal(ssh.calls.filter((call) => call.input !== undefined).length, 0);
  await assert.rejects(readdir(join(state, 'hactl', 'backups')));
});

test('push --if-absent uploads a manifest and files tar, then verifies by hash', async () => {
  const { run, ssh } = await setup();
  const source = await tree({ 'a.py': 'x', 'sub/b.py': 'yy' });
  const desired = remoteComponent({ 'a.py': 'x', 'sub/b.py': 'yy' });
  answerManifests(ssh, { code: 4 }, { code: 0, stdout: desired.manifestOut });
  let uploaded: Buffer | undefined;
  ssh.respondBytes = (_command, input) => {
    uploaded = Buffer.from(input as Uint8Array);
    return { code: 0, stdout: Buffer.from('moved a.py\nmoved sub/b.py\n') };
  };
  const now = new Date('2026-12-07T18:00:00.000Z');
  const result = await run(['components', 'push', 'my_int', '--from', source, '--if-absent'], now);
  assert.equal(result.exitCode, 0, result.stderr);
  const json = result.json() as Record<string, unknown>;
  assert.equal(json['hash'], desired.hash);
  assert.equal(json['restartRequired'], true);
  assert.equal(json['backupId'], undefined);
  assert.ok(uploaded);
  const mtimes: number[] = [];
  for (let offset = 0; offset + 512 <= uploaded.length;) {
    const head = uploaded.subarray(offset, offset + 512);
    if (head.every((byte) => byte === 0)) break;
    const size = Number.parseInt(
      head
        .subarray(124, 136)
        .toString('latin1')
        .replace(/[\0 ]+$/, ''),
      8
    );
    mtimes.push(
      Number.parseInt(
        head
          .subarray(136, 148)
          .toString('latin1')
          .replace(/[\0 ]+$/, ''),
        8
      )
    );
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  assert.ok(mtimes.length >= 3);
  assert.ok(mtimes.every((mtime) => mtime === Math.floor(now.getTime() / 1000)));
  const sent = new Map(parseTar(uploaded).map((entry) => [entry.path, entry.bytes]));
  const manifest = sent.get('manifest')?.toString('utf8') ?? '';
  assert.match(manifest, new RegExp(`${sha256('x')}  a\\.py`));
  assert.equal(sent.get('files/a.py')?.toString('utf8'), 'x');
  assert.equal(sent.get('files/sub/b.py')?.toString('utf8'), 'yy');
});

test('push writes a 0600 backup of the replaced files and prints its backupId', async () => {
  const { run, ssh, state } = await setup();
  const source = await tree({ 'a.py': 'new', 'b.py': 'b' });
  const live = remoteComponent({ 'a.py': 'old', 'b.py': 'b' });
  const desired = remoteComponent({ 'a.py': 'new', 'b.py': 'b' });
  const liveArchive = remoteComponent({ 'a.py': 'old', 'b.py': 'b' });
  answerManifests(
    ssh,
    { code: 0, stdout: live.manifestOut },
    { code: 0, stdout: desired.manifestOut }
  );
  ssh.respondBytes = (_command, input) =>
    input === undefined
      ? { code: 0, stdout: liveArchive.archive }
      : { code: 0, stdout: Buffer.from('moved a.py\n') };
  const result = await run([
    'components',
    'push',
    'my_int',
    '--from',
    source,
    '--if-hash',
    live.hash
  ]);
  assert.equal(result.exitCode, 0, result.stderr);
  const json = result.json() as { backupId: string; changed: string[] };
  assert.deepEqual(json.changed, ['a.py']);
  assert.match(json.backupId, /^\d{8}T\d{6}Z-[0-9a-f]{6}$/);
  const backupPath = join(state, 'hactl', 'backups', `${json.backupId}.json`);
  const saved = JSON.parse(await readFile(backupPath, 'utf8')) as {
    context: string;
    url: string;
    kind: string;
    id: string;
    ssh: string;
    install: unknown;
    manifest: { absent: boolean; hash: string };
    files: { path: string; base64: string }[];
  };
  assert.equal(saved.context, 'home');
  assert.equal(saved.url, 'https://ha.example');
  assert.equal(saved.kind, 'custom-component');
  assert.equal(saved.id, 'my_int');
  assert.equal(saved.ssh, 'lex@host');
  assert.deepEqual(saved.install, { type: 'docker', container: 'ha' });
  assert.equal(saved.manifest.hash, live.hash);
  assert.deepEqual(saved.files, [{ path: 'a.py', base64: Buffer.from('old').toString('base64') }]);
  assert.equal(((await stat(backupPath)).mode & 0o777).toString(8), '600');
});

test('push fails before writing when a replaced file contains the token', async () => {
  const { run, ssh, state } = await setup();
  const source = await tree({ 'a.py': 'new' });
  const live = remoteComponent({ 'a.py': 'secret token-value here' });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  const result = await run([
    'components',
    'push',
    'my_int',
    '--from',
    source,
    '--if-hash',
    live.hash
  ]);
  assert.match(result.stderr, /^ha_error.*active token/);
  assert.equal(ssh.calls.filter((call) => call.input !== undefined).length, 0);
  await assert.rejects(readdir(join(state, 'hactl', 'backups')));
});

test('an interrupted write classifies verified, unknown and untouched files', async () => {
  const { run, ssh } = await setup();
  const source = await tree({ 'a.py': 'new', 'b.py': 'newb' });
  const live = remoteComponent({ 'a.py': 'old', 'b.py': 'oldb' });
  const back = remoteComponent({ 'a.py': 'new', 'b.py': 'oldb' });
  answerManifests(
    ssh,
    { code: 0, stdout: live.manifestOut },
    { code: 0, stdout: back.manifestOut }
  );
  ssh.respondBytes = (_command, input) =>
    input === undefined
      ? { code: 0, stdout: live.archive }
      : { code: 255, stderr: 'write failed', stdout: Buffer.from('moved a.py\n') };
  const result = await run([
    'components',
    'push',
    'my_int',
    '--from',
    source,
    '--if-hash',
    live.hash
  ]);
  assert.match(result.stderr, /^ha_error.*did not verify/);
  assert.match(result.stderr, /Verified: a\.py/);
  assert.match(result.stderr, /Untouched: b\.py/);
  assert.match(result.stderr, /Unknown: none/);
  assert.match(result.stderr, /Backup "\d{8}T\d{6}Z-[0-9a-f]{6}"/);
  assert.equal(ssh.calls.length, 4);
});

test('a write whose read-back cannot run lists every file as unknown', async () => {
  const { run, ssh } = await setup();
  const source = await tree({ 'a.py': 'new', 'b.py': 'newb' });
  const live = remoteComponent({ 'a.py': 'old', 'b.py': 'oldb' });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut }, { code: 255, stderr: 'down' });
  ssh.respondBytes = (_command, input) =>
    input === undefined
      ? { code: 0, stdout: live.archive }
      : { code: 0, stdout: Buffer.from('moved a.py\n') };
  const result = await run([
    'components',
    'push',
    'my_int',
    '--from',
    source,
    '--if-hash',
    live.hash
  ]);
  assert.match(result.stderr, /Unknown: a\.py, b\.py/);
});

test('a guard failure at the remote recheck is a conflict', async () => {
  const { run, ssh } = await setup();
  const source = await tree({ 'a.py': 'new' });
  const live = remoteComponent({ 'a.py': 'old' });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  ssh.respondBytes = (_command, input) =>
    input === undefined ? { code: 0, stdout: live.archive } : { code: 20 };
  const result = await run([
    'components',
    'push',
    'my_int',
    '--from',
    source,
    '--if-hash',
    live.hash
  ]);
  assert.match(result.stderr, /^conflict.*between the check and the write/);
});

test('a symlinked source file is refused before any remote call', async () => {
  const { run, ssh } = await setup();
  const source = await tree({ 'a.py': 'x' });
  await symlink('/etc/hostname', join(source, 'evil.py'));
  const result = await run(['components', 'push', 'my_int', '--from', source, '--if-absent']);
  assert.match(result.stderr, /^usage_error.*symlink/);
  assert.equal(ssh.calls.length, 0);
});

test('push refuses a missing --from directory', async () => {
  const { run } = await setup();
  const result = await run([
    'components',
    'push',
    'my_int',
    '--from',
    join(await tempDir(), 'nope'),
    '--if-absent'
  ]);
  assert.match(result.stderr, /usage_error.*no such directory/);
});

async function componentBackup(state: string, overrides: Partial<ComponentBackup> = {}) {
  const backup = {
    backupId: '20251231T000000Z-aabbcc',
    context: 'home',
    url: 'https://ha.example',
    kind: 'custom-component' as const,
    id: 'my_int',
    createdAt: '2025-12-31T00:00:00.000Z',
    ssh: 'lex@host',
    install: { type: 'docker' as const, container: 'ha' },
    manifest: { absent: true },
    files: [] as { path: string; base64: string }[],
    ...overrides
  };
  const folder = join(state, 'hactl', 'backups');
  await mkdir(folder, { recursive: true });
  await writeBackup(folder, backup);
  return backup.backupId;
}

const b64 = (content: string) => Buffer.from(content).toString('base64');

test('rollback --dry-run previews the files to restore over the live manifest', async () => {
  const { run, ssh, state } = await setup();
  const live = remoteComponent({ 'a.py': 'new', 'b.py': 'b' });
  const backup = await componentBackup(state, {
    files: [
      { path: 'a.py', base64: b64('old') },
      { path: 'b.py', base64: b64('b') },
      { path: 'gone.py', base64: b64('x') }
    ]
  });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  const result = await run(['rollback', backup, '--dry-run']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    kind: 'custom-component',
    id: 'my_int',
    currentHash: live.hash,
    restore: ['a.py', 'gone.py'],
    unchanged: 1
  });
  assert.equal(ssh.calls.length, 1);
});

test('rollback lays the backup files over the live tree and verifies by read-back', async () => {
  const { run, ssh, state } = await setup();
  const live = remoteComponent({ 'a.py': 'new', 'added.py': 'kept' });
  const desired = remoteComponent({ 'a.py': 'old', 'added.py': 'kept' });
  const backup = await componentBackup(state, {
    files: [{ path: 'a.py', base64: b64('old') }]
  });
  answerManifests(
    ssh,
    { code: 0, stdout: live.manifestOut },
    { code: 0, stdout: desired.manifestOut }
  );
  let uploaded: Buffer | undefined;
  ssh.respondBytes = (_command, input) => {
    if (input === undefined) return { code: 0, stdout: live.archive };
    uploaded = Buffer.from(input as Uint8Array);
    return { code: 0, stdout: Buffer.from('moved a.py\n') };
  };
  const result = await run(['rollback', backup, '--if-hash', live.hash]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    kind: 'custom-component',
    id: 'my_int',
    hash: desired.hash,
    restored: ['a.py'],
    restartRequired: true
  });
  assert.ok(uploaded);
  const sent = new Map(parseTar(uploaded).map((entry) => [entry.path, entry.bytes]));
  assert.equal(sent.get('files/a.py')?.toString('utf8'), 'old');
  assert.equal(sent.has('files/added.py'), false);
});

test('rollback fails conflict when the live hash differs from --if-hash', async () => {
  const { run, ssh, state } = await setup();
  const live = remoteComponent({ 'a.py': 'new' });
  const backup = await componentBackup(state, {
    files: [{ path: 'a.py', base64: b64('old') }]
  });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  const result = await run(['rollback', backup, '--if-hash', 'f'.repeat(64)]);
  assert.match(result.stderr, /^conflict.*changed since the --if-hash hash was read/);
  assert.equal(ssh.calls.length, 1);
});

test('rollback refuses a backup bound to another SSH target before connecting', async () => {
  const { run, ssh, state } = await setup();
  const backup = await componentBackup(state, { ssh: 'root@other' });
  const result = await run(['rollback', backup, '--dry-run']);
  assert.match(result.stderr, /^usage_error.*root@other/);
  assert.equal(ssh.calls.length, 0);
});

test('rollback refuses --if-absent for a component backup', async () => {
  const { run, ssh, state } = await setup();
  const backup = await componentBackup(state);
  const result = await run(['rollback', backup, '--if-absent']);
  assert.match(result.stderr, /^usage_error.*--if-absent is not supported for components/);
  assert.equal(ssh.calls.length, 0);
});

test('a backup whose files already match live restores nothing', async () => {
  const { run, ssh, state } = await setup();
  const live = remoteComponent({ 'a.py': 'x' });
  const backup = await componentBackup(state, {
    files: [{ path: 'a.py', base64: b64('x') }]
  });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  const result = await run(['rollback', backup, '--if-hash', live.hash]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    kind: 'custom-component',
    id: 'my_int',
    hash: live.hash,
    restored: [],
    restartRequired: false
  });
  assert.equal(ssh.calls.filter((call) => call.input !== undefined).length, 0);
});

test('rollback fails ha_error when a file it would overwrite contains the token', async () => {
  const { run, ssh, state } = await setup();
  const live = remoteComponent({ 'a.py': 'secret token-value here' });
  const backup = await componentBackup(state, {
    files: [{ path: 'a.py', base64: b64('old') }]
  });
  answerManifests(ssh, { code: 0, stdout: live.manifestOut });
  ssh.respondBytes = () => ({ code: 0, stdout: live.archive });
  const result = await run(['rollback', backup, '--if-hash', live.hash]);
  assert.match(result.stderr, /^ha_error.*active token/);
  assert.equal(ssh.calls.filter((call) => call.input !== undefined).length, 0);
});
