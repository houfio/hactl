import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import pkg from '../../package.json' with { type: 'json' };
import { tempDir } from '../temp-dir.ts';
import { jsonResponse } from './fake-ha.ts';
import { FakeFetch, hactl } from './helpers.ts';

const script = (version: string) => `#!/bin/sh\necho ${version}\n`;
const sha256 = (data: string) => createHash('sha256').update(data).digest('hex');

interface Options {
  readonly latest?: string;
  readonly known?: readonly string[];
  readonly innerVersion?: string;
  readonly digest?: string | null;
  readonly body?: string;
  readonly platform?: string;
  readonly lookupStatus?: number;
}

async function setup(options: Options = {}) {
  const home = await tempDir();
  const folder = join(home, 'bin');
  await mkdir(folder);
  const binary = join(folder, 'hactl');
  await writeFile(binary, 'old');
  await chmod(binary, 0o755);

  const latest = options.latest ?? '999.0.0';
  const known = options.known ?? [latest, '0.0.1'];
  const fetch = new FakeFetch();
  fetch.respond = ({ url }) => {
    if (url.startsWith('https://api.github.com/')) {
      if (options.lookupStatus !== undefined) {
        return new Response('', { status: options.lookupStatus });
      }
      const tag = url.endsWith('/latest') ? latest : /tags\/v(.*)$/.exec(url)?.[1];
      if (tag === undefined || !known.includes(tag)) {
        return new Response('{}', { status: 404 });
      }
      const body = script(options.innerVersion ?? tag);
      return jsonResponse({
        tag_name: `v${tag}`,
        assets: ['hactl-linux-x64', 'hactl-darwin-arm64'].map((name) => ({
          name,
          digest:
            options.digest === undefined
              ? `sha256:${sha256(options.body ?? body)}`
              : options.digest,
          browser_download_url: `https://objects.test/${tag}/${name}`
        }))
      });
    }
    const tag = /objects\.test\/([^/]+)/.exec(url)?.[1] ?? '';
    return new Response(options.body ?? script(options.innerVersion ?? tag));
  };
  const run = (...args: string[]) =>
    hactl(['upgrade', ...args], {
      home,
      fetch,
      binary,
      ...(options.platform === undefined ? {} : { platform: options.platform })
    });
  return { run, fetch, folder, binary };
}

async function assertUntouched(folder: string) {
  assert.equal(await readFile(join(folder, 'hactl'), 'utf8'), 'old');
  assert.deepEqual(await readdir(folder), ['hactl']);
}

function assertFails(result: { exitCode: number; stdout: string; stderr: string }, code: string) {
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, new RegExp(`^${code}: `));
}

test('upgrades to the latest release', async () => {
  const { run, binary, folder } = await setup();
  const result = await run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { from: pkg.version, to: '999.0.0' });
  assert.equal(await readFile(binary, 'utf8'), script('999.0.0'));
  assert.deepEqual(await readdir(folder), ['hactl']);
});

test('the same version downloads and changes nothing', async () => {
  const { run, fetch, folder } = await setup({ latest: pkg.version });
  const result = await run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { from: pkg.version, to: pkg.version });
  assert.equal(fetch.requests.length, 1);
  await assertUntouched(folder);
});

test('an unknown version is not_found', async () => {
  const { run, folder } = await setup();
  assertFails(await run('9.9.9'), 'not_found');
  await assertUntouched(folder);
});

test('a malformed version is a usage_error', async () => {
  const { run, fetch } = await setup();
  assertFails(await run('latest'), 'usage_error');
  assert.equal(fetch.requests.length, 0);
});

test('a digest mismatch is download_failed and changes nothing', async () => {
  const { run, folder } = await setup({
    body: script('999.0.0'),
    digest: `sha256:${'0'.repeat(64)}`
  });
  assertFails(await run(), 'download_failed');
  await assertUntouched(folder);
});

test('a missing digest is download_failed', async () => {
  const { run, folder } = await setup({ digest: null });
  assertFails(await run(), 'download_failed');
  await assertUntouched(folder);
});

test('a binary reporting another version is download_failed', async () => {
  const { run, folder } = await setup({ innerVersion: '998.0.0', latest: '999.0.0' });
  const result = await run();
  assertFails(result, 'download_failed');
  await assertUntouched(folder);
});

test('an interrupted download is download_failed with nothing left behind', async () => {
  const { run, fetch, folder } = await setup();
  const lookup = fetch.respond;
  fetch.respond = (request) => {
    if (request.url.startsWith('https://objects.test/')) {
      throw new TypeError('fetch failed', { cause: new Error('socket hang up') });
    }
    return lookup(request);
  };
  assertFails(await run(), 'download_failed');
  await assertUntouched(folder);
});

test('from source it fails with not_a_binary', async () => {
  const home = await tempDir();
  const fetch = new FakeFetch();
  assertFails(await hactl(['upgrade'], { home, fetch }), 'not_a_binary');
  assert.equal(fetch.requests.length, 0);
});

test('a folder that is not writable fails with upgrade_not_writable', async (t) => {
  if (process.getuid?.() === 0) {
    t.skip('root can write anywhere');
    return;
  }
  const { run, folder, fetch } = await setup();
  await chmod(folder, 0o555);
  const result = await run();
  await chmod(folder, 0o755);
  assertFails(result, 'upgrade_not_writable');
  assert.match(result.stderr, new RegExp(folder));
  assert.equal(fetch.requests.length, 0);
});

const installScript = new URL('../../install.sh', import.meta.url).pathname;
const fixture = JSON.parse(
  await readFile(new URL('fixtures/github/release.json', import.meta.url), 'utf8')
);
const binary = '#!/bin/sh\necho 0.1.0\n';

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
async function install(options: Setup = {}) {
  const work = await tempDir();
  const stubs = join(work, 'stubs');
  const target = join(work, 'bin');
  const release = structuredClone(fixture);
  for (const asset of release.assets) {
    asset.digest = options.digest === undefined ? `sha256:${sha256(binary)}` : options.digest;
    asset.browser_download_url = `https://download.test/${asset.name}`;
  }
  await writeFile(join(work, 'api.json'), JSON.stringify(release, null, options.pretty ? 2 : 0));
  await writeFile(join(work, 'body'), options.body ?? binary);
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
    ${options.api === 'fail' ? 'exit 22' : `cat "${work}/api.json"`} ;;
  https://download.test/*)
    ${options.downloadFails ? `head -c 3 "${work}/body" > "$out"; exit 18` : `cat "${work}/body" > "$out"`} ;;
  *) exit 6 ;;
esac`
  );
  await tool(
    'uname',
    `[ "$1" = -s ] && echo ${options.os ?? 'Linux'} || echo ${options.arch ?? 'x86_64'}`
  );

  const child = spawn('sh', [installScript], {
    env: {
      PATH: `${stubs}:/usr/bin:/bin`,
      HOME: work,
      HACTL_INSTALL_DIR: target,
      ...options.env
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

test('an unknown version fails and installs nothing', async () => {
  const result = await install({ api: 'fail', env: { HACTL_VERSION: '9.9.9' } });
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /release lookup failed for v9\.9\.9/);
  assert.deepEqual(result.listing, []);
});

test('an unsupported platform installs nothing', async () => {
  const setups = [{ os: 'Darwin', arch: 'x86_64' }, { os: 'FreeBSD' }, { arch: 'i686' }];
  await Promise.all(
    setups.map(async (candidate) => {
      const result = await install(candidate);
      assert.notEqual(result.code, 0);
      assert.match(result.stderr, /unsupported platform/);
      assert.deepEqual(result.listing, []);
    })
  );
});

test('says when the install directory is not on PATH', async () => {
  const result = await install();
  assert.match(result.stdout, /Add .* to your PATH/);
});

test('a missing digest refuses to install', async () => {
  const result = await install({ digest: null });
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /no digest found/);
  assert.deepEqual(result.listing, []);
});
