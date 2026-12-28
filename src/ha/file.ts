import {
  causeMessage,
  DownloadFailedError,
  NotFoundError,
  TimeoutError,
  UnreachableError
} from '../core/errors.ts';
import type { ActiveContext } from '../local/active.ts';
import { baseUrl } from '../local/contexts.ts';
import { refusedError } from './http.ts';

/** `fetch` gives up on silent servers by itself, with these codes. */
const silent = new Set(['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);

/** Names only the server, as addresses can hold credentials. */
function transportError(error: unknown, host: string, signal: AbortSignal): unknown {
  if (signal.aborted) return signal.reason;
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : undefined;
  if (cause && 'code' in cause && silent.has(String(cause.code)))
    return new TimeoutError(`${host} stopped sending data`);
  return new UnreachableError(
    `cannot download from ${host}: ${cause ? causeMessage(cause) : 'the request failed'}`
  );
}

/** Requests a file at an address HA gave. Only the context's own server gets the token. */
export async function openFile(
  fetchFn: typeof fetch,
  active: ActiveContext,
  id: string,
  address: string,
  signal: AbortSignal
) {
  const base = baseUrl(active.context);
  const relative = address.startsWith('/') && !address.startsWith('//');
  const url = URL.parse(relative ? base + address : address, base);
  if (url === null || !['http:', 'https:'].includes(url.protocol))
    throw new DownloadFailedError(`Home Assistant gave no address to download "${id}" from`);
  const own = url.origin === new URL(base).origin;
  const headers: Record<string, string> = {};
  if (own) headers['Authorization'] = `Bearer ${(await active.bearer()).reveal()}`;
  else if (url.username || url.password)
    headers['Authorization'] =
      `Basic ${Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString('base64')}`;
  // `fetch` refuses addresses with credentials.
  url.username = '';
  url.password = '';
  let response: Response;
  try {
    // A redirect could hand the token to another server.
    response = await fetchFn(url, { headers, signal, redirect: own ? 'error' : 'follow' });
  } catch (error) {
    throw transportError(error, url.host, signal);
  }
  if (response.status === 404 || response.status === 410)
    throw new NotFoundError(`"${id}" was not found on ${url.host}`);
  if (!response.ok)
    throw own
      ? await refusedError(fetchFn, active, response, `downloading "${id}"`)
      : new DownloadFailedError(`${url.host} answered HTTP ${response.status}`);
  return { response, chunks: read(response, url.host, signal) };
}

async function* read(response: Response, host: string, signal: AbortSignal) {
  try {
    if (response.body) yield* response.body as AsyncIterable<Uint8Array>;
  } catch (error) {
    throw transportError(error, host, signal);
  }
}
