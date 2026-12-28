import { lstat, open, rm, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import {
  ConflictError,
  DownloadFailedError,
  HaCommandError,
  HaError,
  NotFoundError,
  TimeoutError,
  UsageError
} from '../core/errors.ts';
import { fileType, isStream, mediaType, sniffLength } from '../core/media-type.ts';
import { errorMessage, text } from '../core/util.ts';
import { parseDuration, startDurationTimer } from '../core/window.ts';
import { openFile } from '../ha/file.ts';
import { type ConnectionEnv, type Ha, withHa } from '../ha/http.ts';
import { browseMedia, mediaScheme, resolveMedia } from '../ha/media.ts';
import { entityIdPattern } from '../kinds/registry.ts';
import { resolveActiveContext } from '../local/active.ts';

export const defaultTimeout = '5m';

interface DownloadFlags {
  readonly output: string;
  readonly thumbnail?: boolean | undefined;
  readonly timeout?: { readonly ms: bigint; readonly text: string } | undefined;
}

type DownloadEnv = ConnectionEnv & {
  readonly cwd: string;
  readonly onInterrupt: (listener: () => void) => () => void;
};

/** Domains with a route of their own; other entities may show a picture. */
const stillRoutes: Readonly<Record<string, string>> = {
  camera: '/api/camera_proxy',
  image: '/api/image_proxy'
};

const occupied = (path: string) =>
  new ConflictError(`"${path}" already exists`, 'Choose another --output, or move the file first.');

function streamOnly(id: string) {
  const entity = /^media-source:\/\/(?:camera|image)\/(.+)$/.exec(id)?.[1];
  const hint = entity
    ? `For a still, use the entity ID: \`hactl download ${entity} --output <file>\`.`
    : id.startsWith(mediaScheme)
      ? 'A preview may be available with --thumbnail.'
      : undefined;
  return new DownloadFailedError(
    `Home Assistant only offers a stream for "${id}", not a finished file`,
    hint
  );
}

async function checkOutput(path: string) {
  const parent = await stat(dirname(path)).catch(() => undefined);
  if (!parent?.isDirectory())
    throw new UsageError(`The folder "${dirname(path)}" for --output does not exist`);
  if (await lstat(path).catch(() => undefined)) throw occupied(path);
}

async function thumbnailOf({ session }: Ha, id: string) {
  const none = () => new NotFoundError(`Home Assistant gives no preview for "${id}"`);
  try {
    const { thumbnail } = await browseMedia(session, id);
    if (!thumbnail) throw none();
    return thumbnail;
  } catch (error) {
    if (error instanceof HaCommandError && error.haCode === 'browse_media_failed') throw none();
    throw error;
  }
}

async function fileOf({ session }: Ha, id: string) {
  try {
    const media = await resolveMedia(session, id);
    if (isStream(mediaType(media.mime_type))) throw streamOnly(id);
    return media.url;
  } catch (error) {
    if (error instanceof HaCommandError && error.haCode === 'resolve_media_failed')
      throw new HaError(
        error.message,
        'If this is a folder, open it with `hactl get media` and use the ID of a playable item.'
      );
    throw error;
  }
}

async function pictureOf({ read }: Ha, id: string) {
  const state = (await read('states')).find((item) => item.entity_id === id);
  if (state === undefined) throw new NotFoundError(`entity "${id}" does not exist`);
  const picture = text(state.attributes['entity_picture']);
  if (picture === undefined) throw new NotFoundError(`entity "${id}" has no picture`);
  return picture;
}

/** Reads enough to know the type, then gives the start and the rest. */
async function inspect(id: string, declared: string, chunks: AsyncGenerator<Uint8Array>) {
  const start: Uint8Array[] = [];
  let length = 0;
  while (length < sniffLength) {
    // eslint-disable-next-line no-await-in-loop -- Chunks arrive in order.
    const next = await chunks.next();
    if (next.done) break;
    start.push(next.value);
    length += next.value.length;
  }
  if (length === 0) throw new DownloadFailedError(`"${id}" is empty`);
  const contentType = fileType(Buffer.concat(start), declared);
  if (contentType === 'stream') throw streamOnly(id);
  if (contentType === undefined)
    throw new DownloadFailedError(
      `"${id}" is not an image, video or audio file${declared && ` but ${declared}`}`
    );
  return { contentType, start };
}

/** Creates the file only if it does not exist, and removes it again on failure. */
async function save(
  path: string,
  start: readonly Uint8Array[],
  chunks: AsyncIterable<Uint8Array>
): Promise<number> {
  const failed = (error: unknown) =>
    new DownloadFailedError(`cannot write "${path}": ${errorMessage(error)}`);
  const file = await open(path, 'wx', 0o600).catch((error: NodeJS.ErrnoException) => {
    throw error.code === 'EEXIST' ? occupied(path) : failed(error);
  });
  let bytes = 0;
  const write = async (chunk: Uint8Array) => {
    await file.writeFile(chunk).catch((error: unknown) => {
      throw failed(error);
    });
    bytes += chunk.length;
  };
  try {
    // eslint-disable-next-line no-await-in-loop -- Write in order.
    for (const chunk of start) await write(chunk);
    for await (const chunk of chunks) await write(chunk);
    await file.close();
    return bytes;
  } catch (error) {
    await file.close().catch(() => undefined);
    await rm(path, { force: true });
    throw error;
  }
}

export async function download(env: DownloadEnv, id: string, flags: DownloadFlags) {
  const media = id.startsWith(mediaScheme);
  const domain = entityIdPattern.test(id) ? id.split('.')[0] : undefined;
  if (!media && domain === undefined)
    throw new UsageError(
      `"${id}" is not an entity ID or a media ID starting with ${mediaScheme}`,
      'Find IDs with `hactl get entity` or `hactl get media`.'
    );
  if (flags.thumbnail && !media)
    throw new UsageError('--thumbnail needs a media ID; an entity ID already gives its picture');
  if (flags.output === '-') throw new UsageError('--output needs a file, not standard output');
  const path = resolve(env.cwd, flags.output);
  await checkOutput(path);
  const active = await resolveActiveContext(env, 'read');

  const limit = flags.timeout ?? {
    ms: parseDuration('--timeout', defaultTimeout),
    text: defaultTimeout
  };
  const stop = new AbortController();
  const stopped = Promise.withResolvers<never>();
  stopped.promise.catch(() => undefined);
  stop.signal.addEventListener('abort', () => stopped.reject(stop.signal.reason));
  const cancelTimer = startDurationTimer(limit.ms, () =>
    stop.abort(
      new TimeoutError(
        `"${id}" was not complete within ${limit.text}`,
        'Allow more time with --timeout. A live stream never completes.'
      )
    )
  );
  const off = env.onInterrupt(() =>
    stop.abort(new DownloadFailedError('the download was interrupted'))
  );
  try {
    const route = domain === undefined ? undefined : stillRoutes[domain];
    const locate = media ? (flags.thumbnail ? thumbnailOf : fileOf) : pictureOf;
    const address = route
      ? `${route}/${id}`
      : await Promise.race([withHa(env, (ha) => locate(ha, id), active), stopped.promise]);
    const { response, chunks } = await openFile(env.fetch, active, id, address, stop.signal);
    const declared = mediaType(response.headers.get('content-type'));
    if (isStream(declared) || [...response.headers.keys()].some((key) => key.startsWith('icy-')))
      throw streamOnly(id);
    const { contentType, start } = await inspect(id, declared, chunks);
    return { id, path, contentType, bytes: await save(path, start, chunks) };
  } finally {
    cancelTimer();
    off();
    // Ends a transfer that was refused halfway, which would keep the process alive.
    stop.abort();
  }
}
