import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import pkg from '../package.json' with { type: 'json' };
import { FakeFetch, hactl, jsonResponse, tempDir } from './helpers.ts';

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

test('installs a specific version, with or without a v, older included', async () => {
  await Promise.all(
    ['0.0.1', 'v0.0.1'].map(async (version) => {
      const { run, binary } = await setup({ latest: '9.0.0' });
      const result = await run(version);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(result.json(), { from: pkg.version, to: '0.0.1' });
      assert.equal(await readFile(binary, 'utf8'), script('0.0.1'));
    })
  );
});

test('the same version downloads and changes nothing', async () => {
  const { run, fetch, folder } = await setup({ latest: pkg.version });
  const result = await run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), { from: pkg.version, to: pkg.version });
  assert.equal(fetch.requests.length, 1);
  await assertUntouched(folder);
});

test('an unsuccessful replacement reports upgrade_not_writable and removes the staging file', async () => {
  const { run, binary, folder } = await setup();
  await rename(binary, `${binary}.old`);
  await mkdir(binary);
  const result = await run();
  assertFails(result, 'upgrade_not_writable');
  assert.ok(result.stderr.includes(binary));
  assert.deepEqual((await readdir(folder)).sort(), ['hactl', 'hactl.old']);
  assert.equal(await readFile(`${binary}.old`, 'utf8'), 'old');
});

test('an unknown version is not_found', async () => {
  const { run, folder } = await setup();
  assertFails(await run('9.9.9'), 'not_found');
  await assertUntouched(folder);
});

test('a release without this platform binary is not_found', async () => {
  const { run } = await setup({ platform: 'linux-arm64' });
  assertFails(await run(), 'not_found');
});

test('a malformed version is a usage_error', async () => {
  const { run, fetch } = await setup();
  assertFails(await run('latest'), 'usage_error');
  assert.equal(fetch.requests.length, 0);
});

test('an offline machine is unreachable, and so is rate limiting', async () => {
  const offline = await setup();
  offline.fetch.respond = () => {
    throw new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND') });
  };
  assertFails(await offline.run(), 'unreachable');
  await assertUntouched(offline.folder);

  const limited = await setup({ lookupStatus: 403 });
  const result = await limited.run();
  assertFails(result, 'unreachable');
  assert.match(result.stderr, /rate limit to reset/);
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
