import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { tempDir } from '../temp-dir.ts';
import { hactl, setup as baseSetup, speedUp } from './helpers.ts';

const png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(100, 7)]);
const mp4 = Buffer.concat([Buffer.from('\0\0\0\x18ftypmp42', 'latin1'), Buffer.alloc(100, 7)]);
const event = 'media-source://acme/cam|1/event==';

type Item = Record<string, unknown>;
const item = (id: string, extra: Item = {}): Item => ({
  media_content_id: id,
  title: id.slice(-5),
  media_class: 'video',
  can_play: false,
  can_expand: false,
  thumbnail: null,
  ...extra
});

const answer = (
  body: ConstructorParameters<typeof Response>[0],
  type = '',
  status = 200,
  headers = {}
) => new Response(body, { status, headers: { ...(type && { 'content-type': type }), ...headers } });

async function setup(options: Parameters<typeof baseSetup>[0] = {}) {
  const env = await baseSetup(options);
  const cwd = await tempDir();
  const folders: Record<string, Item> = {};
  const files: Record<string, { url: string; mime_type: string }> = {};
  env.ha.onCommand = (command, message) => {
    const kind = /^media_source\/(browse|resolve)_media$/.exec(command)?.[1];
    if (!kind) return;
    const id = String(message?.['media_content_id'] ?? '');
    const found = (kind === 'browse' ? folders : files)[id];
    delete env.ha.failures[command];
    if (found) env.ha.results[command] = found;
    else env.ha.failures[command] = { code: `${kind}_media_failed`, message: 'Unknown item' };
  };
  const run = (...args: string[]) => env.run(args, undefined, { cwd });
  const save = (id: string, ...args: string[]) => run('download', id, '--output', 'out', ...args);
  return { ...env, cwd, folders, files, run, save };
}

const token = (init: RequestInit | undefined) => new Headers(init?.headers).get('Authorization');

test('media keeps the order of HA, marks what an item can do and never prints previews', async () => {
  const { run, folders } = await setup();
  const children = [
    item('media-source://zeta', { can_expand: true }),
    item('media-source://custom', { can_expand: true, can_play: true, thumbnail: '/x?authSig=s' })
  ];
  folders[''] = item('media-source://', { children });
  const sources = [
    { id: 'media-source://zeta', title: '/zeta', type: 'video', expandable: true },
    { id: 'media-source://custom', title: 'ustom', type: 'video', playable: true, expandable: true }
  ];
  assert.deepEqual((await run('get', 'media')).json(), sources);
  assert.deepEqual((await run('get', 'media', '--count')).json(), { count: 2 });
  folders['media-source://acme'] = item('media-source://acme', {
    can_expand: true,
    not_shown: 3,
    children
  });
  assert.deepEqual((await run('get', 'media', 'media-source://acme')).json(), {
    id: 'media-source://acme',
    title: '/acme',
    type: 'video',
    expandable: true,
    notShown: 3,
    children: sources
  });
});

test('a media ID that cannot be opened points to download, another form fails offline', async () => {
  const { run, ha } = await setup();
  const file = await run('get', 'media', 'media-source://media_source/local/a.jpg');
  assert.match(file.stderr, /^ha_error: .*Unknown item\nhint: .*hactl download/);
  assert.equal(file.stdout, '');
  const connections = ha.urls.length;
  assert.match((await run('get', 'media', 'camera.door')).stderr, /^usage_error/);
  assert.equal(ha.urls.length, connections);
});

test('cameras and images use their own route, with the token and a path prefix', async () => {
  const { save, run, fetch, ha, cwd } = await setup({ url: 'https://ha.example/prefix/' });
  fetch.respond = () => answer(png, 'image/jpeg');
  const result = await save('camera.door');
  assert.equal(result.stderr, '');
  const path = join(cwd, 'out');
  assert.deepEqual(result.json(), {
    id: 'camera.door',
    path,
    contentType: 'image/png',
    bytes: png.length
  });
  assert.deepEqual(await readFile(path), png);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.equal((await run('download', 'image.map', '--output', 'map')).exitCode, 0);
  assert.deepEqual(
    fetch.requests.map(({ url, init }) => [url, token(init), init?.redirect]),
    ['camera_proxy/camera.door', 'image_proxy/image.map'].map((route) => [
      `https://ha.example/prefix/api/${route}`,
      'Bearer abc.def.ghi',
      'error'
    ])
  );
  assert.deepEqual(ha.urls, []);
});

test('other entities give the picture HA shows, without the token for another server', async () => {
  const { save, store, fetch } = await setup({ mode: 'read-only' });
  store.pushState('media_player.tv', 'playing', {
    entity_picture: 'https://user:p%40ss@cdn.example/cover.png?key=private'
  });
  store.pushState('sensor.plain', '1');
  fetch.respond = () => answer(png, 'image/png');
  const cover = await save('media_player.tv');
  assert.equal(cover.exitCode, 0, cover.stderr);
  const [request] = fetch.requests;
  assert.equal(request?.url, 'https://cdn.example/cover.png?key=private');
  assert.equal(token(request?.init), `Basic ${Buffer.from('user:p@ss').toString('base64')}`);
  assert.equal(request?.init?.redirect, 'follow');
});

test('an entity without a picture is told apart from a missing entity', async () => {
  const { save, store } = await setup();
  store.pushState('sensor.plain', '1');
  assert.match((await save('sensor.plain')).stderr, /^not_found: .*has no picture/);
  assert.match((await save('sensor.absent')).stderr, /^not_found: .*does not exist/);
});

test('a media item is saved byte for byte and a vanished file is not_found', async () => {
  const { save, files, fetch, cwd } = await setup();
  files[event] = { url: '/api/acme/clip?authSig=private', mime_type: 'image/jpeg' };
  fetch.respond = () => answer('404: Not Found', 'text/plain', 404);
  const missing = await save(event);
  assert.match(missing.stderr, /^not_found/);
  assert.doesNotMatch(missing.stderr, /private/);
  fetch.respond = () => answer(mp4, 'application/octet-stream');
  const saved = await save(event);
  assert.partialDeepStrictEqual(saved.json(), { contentType: 'video/mp4', bytes: mp4.length });
  assert.deepEqual(await readFile(join(cwd, 'out')), mp4);
  assert.match((await save('media-source://acme/other')).stderr, /^conflict/);
});

test('--thumbnail saves the preview of the item and never resolves it', async () => {
  const { save, run, folders, fetch, ha, cwd } = await setup();
  folders[event] = item(event, { can_play: true, thumbnail: '/api/acme/thumb' });
  folders['media-source://acme/bare'] = item('media-source://acme/bare');
  fetch.respond = () => answer('GIF89a....', 'video/mp4');
  for (const id of ['media-source://acme/bare', 'media-source://acme/unknown'])
    // eslint-disable-next-line no-await-in-loop -- Results are set per command.
    assert.match((await save(id, '--thumbnail')).stderr, /^not_found: .*no preview/);
  assert.partialDeepStrictEqual((await save(event, '--thumbnail')).json(), {
    contentType: 'image/gif'
  });
  assert.equal(token(fetch.requests[0]?.init), 'Bearer abc.def.ghi');
  assert.ok(!ha.sent.some((message) => message['type'] === 'media_source/resolve_media'));
  const connections = ha.urls.length;
  const entity = await run('download', 'camera.door', '--thumbnail', '--output', 'new');
  assert.match(entity.stderr, /^usage_error/);
  assert.equal(ha.urls.length, connections);
  assert.deepEqual(await readdir(cwd), ['out']);
});

test('unusable IDs and output paths fail offline and keep existing files', async () => {
  const { run, ha, fetch, cwd } = await setup();
  await writeFile(join(cwd, 'taken'), 'mine');
  await mkdir(join(cwd, 'folder'));
  for (const [id, output, code] of [
    ['camera.door', 'taken', 'conflict'],
    ['camera.door', 'folder', 'conflict'],
    ['camera.door', 'missing/out', 'usage_error'],
    ['camera.door', '-', 'usage_error'],
    ['/api/config', 'out', 'usage_error']
  ] as const)
    // eslint-disable-next-line no-await-in-loop -- Checks share one folder.
    assert.match((await run('download', id, '--output', output)).stderr, new RegExp(`^${code}`));
  assert.match((await run('download', 'camera.door')).stderr, /^usage_error/);
  assert.equal(await readFile(join(cwd, 'taken'), 'utf8'), 'mine');
  assert.deepEqual([ha.urls, fetch.requests], [[], []]);
});

test('streams, pages and empty answers are refused without a file', async () => {
  const { save, files, fetch, cwd } = await setup();
  files[event] = { url: '/clip', mime_type: 'video/mp4' };
  for (const [response, message] of [
    [() => answer('--frame', 'multipart/x-mixed-replace; boundary=frame'), /only offers a stream/],
    [() => answer('#EXTM3U\n', 'audio/mpeg'), /only offers a stream/],
    [() => answer('ID3', 'audio/mpeg', 200, { 'icy-name': 'Radio' }), /only offers a stream/],
    [() => answer('<!DOCTYPE html><p>Log in', 'image/jpeg'), /not an image, video or audio/],
    [() => answer('{}', 'application/json'), /but application\/json/],
    [() => answer(null, 'image/png'), /is empty/]
  ] as const) {
    fetch.respond = response;
    // eslint-disable-next-line no-await-in-loop -- Responses are set per request.
    const result = await save(event);
    assert.match(result.stderr, /^download_failed/);
    assert.match(result.stderr, message);
    assert.equal(result.stdout, '');
  }
  const camera = 'media-source://camera/camera.door';
  files[camera] = { url: '/live', mime_type: 'application/vnd.apple.mpegurl' };
  const requests = fetch.requests.length;
  assert.match((await save(camera)).stderr, /hint: .*hactl download camera\.door/);
  assert.equal(fetch.requests.length, requests);
  assert.deepEqual(await readdir(cwd), []);
  fetch.respond = () => answer('ID3 sound', 'audio/mpeg');
  assert.partialDeepStrictEqual((await save(event)).json(), { contentType: 'audio/mpeg' });
});

test('errors tell HA refusals from other servers and keep addresses out', async () => {
  const { save, files, fetch } = await setup();
  const own = event;
  const other = 'media-source://cloud/clip';
  files[own] = { url: 'https://ha.example/clip?sig=private', mime_type: 'video/mp4' };
  files[other] = { url: 'http://10.0.0.5:8096/secret?key=private', mime_type: 'video/mp4' };
  const refuse = async (id: string, respond: typeof fetch.respond) => {
    fetch.respond = respond;
    const { stderr } = await save(id);
    assert.doesNotMatch(stderr, /private|secret/);
    return stderr;
  };
  const accepted = ({ url }: { url: string }) =>
    url.endsWith('/api/config')
      ? Response.json({ version: '1', state: 'RUNNING', components: [] })
      : answer('', '', 401);
  assert.match(await refuse(own, accepted), /^ha_error: .*needs an admin token/);
  assert.match(await refuse(own, () => answer('', '', 401)), /^unauthorized/);
  assert.match(await refuse(own, () => answer('', '', 503)), /^ha_error: .*503/);
  assert.match(
    await refuse(other, () => answer('', '', 401)),
    /^download_failed: 10\.0\.0\.5:8096/
  );
  const lost = () => {
    throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED') });
  };
  assert.match(await refuse(other, lost), /^unreachable: .*10\.0\.0\.5:8096/);
  const silent = () => {
    const cause = Object.assign(new Error('x'), { code: 'UND_ERR_HEADERS_TIMEOUT' });
    throw new TypeError('fetch failed', { cause });
  };
  assert.match(await refuse(other, silent), /^timeout/);
  files[other] = { url: 'file:///etc/private', mime_type: 'video/mp4' };
  assert.match(await refuse(other, lost), /^download_failed/);
});

/** Sends `first`, then waits until the request is aborted. */
const endless =
  (first: Uint8Array, started?: () => void) =>
  ({ init }: { init: RequestInit | undefined }) =>
    answer(
      new ReadableStream({
        start(controller) {
          controller.enqueue(first);
          init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason));
        },
        pull: () => started?.()
      }),
      'audio/mpeg'
    );

test('a broken, endless or interrupted transfer leaves no file', async (t) => {
  speedUp(t);
  const env = await setup();
  const { save, fetch, cwd, home, keychain, ha } = env;
  fetch.respond = () =>
    answer(
      new ReadableStream({
        start: (controller) => controller.enqueue(png),
        pull: (controller) => controller.error(new TypeError('terminated'))
      }),
      'image/png'
    );
  assert.match((await save('camera.door')).stderr, /^unreachable/);
  assert.deepEqual(await readdir(cwd), []);
  fetch.respond = endless(png);
  assert.match((await save('camera.door', '--timeout', '1s')).stderr, /^timeout: .*within 1s/);
  assert.deepEqual(await readdir(cwd), []);
  let interrupt = () => undefined as void;
  let removed = false;
  fetch.respond = endless(png, () => setTimeout(interrupt, 20));
  const result = await hactl(['download', 'camera.door', '--output', 'out'], {
    home,
    keychain,
    ha,
    fetch,
    cwd,
    onInterrupt: (listener) => {
      interrupt = listener;
      return () => void (removed = true);
    }
  });
  assert.match(result.stderr, /^download_failed: .*interrupted/);
  assert.equal(result.stdout, '');
  assert.ok(removed);
  assert.deepEqual(await readdir(cwd), []);
});

test('a file that appears during the request is not overwritten', async () => {
  const { save, fetch, cwd } = await setup();
  fetch.respond = async () => {
    await writeFile(join(cwd, 'out'), 'mine');
    return answer(png, 'image/png');
  };
  assert.match((await save('camera.door')).stderr, /^conflict/);
  assert.equal(await readFile(join(cwd, 'out'), 'utf8'), 'mine');
});
