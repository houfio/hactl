import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { tempDir } from './helpers.ts';

const script = new URL('../install.sh', import.meta.url).pathname;
const fixture = JSON.parse(
  await readFile(new URL('fixtures/github/release.json', import.meta.url), 'utf8')
);
const binary = '#!/bin/sh\necho 0.1.0\n';
const sha256 = (data: string) => createHash('sha256').update(data).digest('hex');

interface Setup {
  readonly os?: string;
  readonly arch?: string;
  readonly api?: 'ok' | 'fail';
  readonly pretty?: boolean;
  readonly digest?: string | null;
  readonly body?: string;
  readonly downloadFails?: boolean;
  readonly env?: Record<string, string>;
}

/** Runs install.sh with `curl` and `uname` stubbed; the API answers with the captured release, patched for the stub binary. */
async function install(setup: Setup = {}) {
  const work = await tempDir();
  const stubs = join(work, 'stubs');
  const target = join(work, 'bin');
  const release = structuredClone(fixture);
  for (const asset of release.assets) {
    asset.digest = setup.digest === undefined ? `sha256:${sha256(binary)}` : setup.digest;
    asset.browser_download_url = `https://download.test/${asset.name}`;
  }
  await writeFile(join(work, 'api.json'), JSON.stringify(release, null, setup.pretty ? 2 : 0));
  await writeFile(join(work, 'body'), setup.body ?? binary);
  const tool = async (name: string, body: string) => {
    await writeFile(join(stubs, name), `#!/bin/sh\n${body}`);
    await chmod(join(stubs, name), 0o755);
  };
  await import('node:fs/promises').then((fs) => fs.mkdir(stubs));
  await tool(
    'curl',
    `echo "$@" >> "${work}/curl.log"
for last; do :; done
out=
prev=
for arg; do [ "$prev" = -o ] && out=$arg; prev=$arg; done
case "$last" in
  https://api.github.com/*)
    ${setup.api === 'fail' ? 'exit 22' : `cat "${work}/api.json"`} ;;
  https://download.test/*)
    ${setup.downloadFails ? `head -c 3 "${work}/body" > "$out"; exit 18` : `cat "${work}/body" > "$out"`} ;;
  *) exit 6 ;;
esac`
  );
  await tool(
    'uname',
    `[ "$1" = -s ] && echo ${setup.os ?? 'Linux'} || echo ${setup.arch ?? 'x86_64'}`
  );

  const child = spawn('sh', [script], {
    env: {
      PATH: `${stubs}:/usr/bin:/bin`,
      HOME: work,
      HACTL_INSTALL_DIR: target,
      ...setup.env
    }
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
  const code = await new Promise<number>((resolve) => child.on('close', (c) => resolve(c ?? 1)));
  const listing = await readdir(target).catch(() => []);
  const curls = await readFile(join(work, 'curl.log'), 'utf8').catch(() => '');
  return { code, stdout, stderr, listing, target, curls };
}

test('installs the latest release for the platform, however the JSON is laid out', async () => {
  await Promise.all(
    [false, true].map(async (pretty) => {
      const result = await install({ pretty });
      assert.equal(result.code, 0, result.stderr);
      assert.deepEqual(result.listing, ['hactl']);
      assert.match(result.stdout, /Installed hactl 0\.1\.0 to /);
      assert.ok(((await stat(join(result.target, 'hactl'))).mode & 0o111) !== 0);
      assert.match(result.curls, /releases\/latest/);
      assert.match(result.curls, /download\.test\/hactl-linux-x64/);
    })
  );
});

test('maps aarch64 and macOS to the matching asset', async () => {
  const [mac, linux] = await Promise.all([
    install({ os: 'Darwin', arch: 'arm64' }),
    install({ arch: 'aarch64' })
  ]);
  assert.equal(mac.code, 0, mac.stderr);
  assert.match(mac.curls, /download\.test\/hactl-darwin-arm64/);
  assert.match(linux.curls, /hactl-linux-arm64/);
});

test('HACTL_VERSION pins the release, with or without a v', async () => {
  await Promise.all(
    ['0.2.0', 'v0.2.0'].map(async (version) => {
      const result = await install({ env: { HACTL_VERSION: version } });
      assert.equal(result.code, 0, result.stderr);
      assert.match(result.curls, /releases\/tags\/v0\.2\.0/);
    })
  );
});

test('an unknown version fails and installs nothing', async () => {
  const result = await install({ api: 'fail', env: { HACTL_VERSION: '9.9.9' } });
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /release lookup failed for v9\.9\.9/);
  assert.deepEqual(result.listing, []);
});

test('an unsupported platform installs nothing', async () => {
  const setups = [{ os: 'Darwin', arch: 'x86_64' }, { os: 'FreeBSD' }, { arch: 'i686' }];
  await Promise.all(
    setups.map(async (setup) => {
      const result = await install(setup);
      assert.notEqual(result.code, 0);
      assert.match(result.stderr, /unsupported platform/);
      assert.deepEqual(result.listing, []);
    })
  );
});

test('a digest mismatch installs nothing and leaves no temp file', async () => {
  const result = await install({ body: '#!/bin/sh\necho 0.0.1\n' });
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /digest mismatch/);
  assert.deepEqual(result.listing, []);
});

test('a missing digest refuses to install', async () => {
  const result = await install({ digest: null });
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /no digest found/);
  assert.deepEqual(result.listing, []);
});

test('an API failure installs nothing', async () => {
  const result = await install({ api: 'fail' });
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /release lookup failed/);
  assert.deepEqual(result.listing, []);
});

test('an interrupted download installs nothing and leaves no temp file', async () => {
  const result = await install({ downloadFails: true });
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /downloading hactl-linux-x64 failed/);
  assert.deepEqual(result.listing, []);
});

test('a binary that fails to run is not installed', async () => {
  const body = '#!/bin/sh\necho "libatomic.so.1: cannot open shared object file" >&2\nexit 127\n';
  const result = await install({ body, digest: `sha256:${sha256(body)}` });
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /libatomic1/);
  assert.deepEqual(result.listing, []);
});

test('says when the install directory is not on PATH', async () => {
  const result = await install();
  assert.match(result.stdout, /Add .* to your PATH/);
});
