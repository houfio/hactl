import { type } from 'arktype';
import type { ResolvedContext } from './contexts.ts';
import { HaError, UnauthorizedError, UnreachableError } from './errors.ts';
import type { Secret } from './secret.ts';

const timeoutMs = 10_000;

/** Only the fields hactl reads; HA adds fields over time, so the rest is ignored. */
export const haConfig = type({ version: 'string', state: 'string', components: 'string[]' });
export type HaConfig = typeof haConfig.infer;

export function apiUrl(context: ResolvedContext, path: string): string {
  return `${context.url.replace(/\/+$/, '')}${path}`;
}

function describeCause(exc: unknown): string {
  if (exc instanceof Error && exc.name === 'TimeoutError') {
    return `no answer within ${timeoutMs / 1000} seconds`;
  }
  const cause = exc instanceof Error && exc.cause instanceof Error ? exc.cause : exc;
  return cause instanceof Error ? cause.message : String(cause);
}

/** GETs `path` from the context's HA and returns the parsed JSON body. */
export async function getJson(
  fetchFn: typeof fetch,
  context: ResolvedContext,
  token: Secret,
  path: string
): Promise<unknown> {
  const url = apiUrl(context, path);
  let response: Response;
  try {
    response = await fetchFn(url, {
      headers: { Authorization: `Bearer ${token.reveal()}` },
      // A redirect could hand the token to another URL than the context's own.
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (exc) {
    const cause = describeCause(exc);
    throw new UnreachableError(
      `cannot reach ${url}: ${cause}`,
      /redirect/i.test(cause)
        ? `The URL redirects; set the final URL with \`hactl ctx set ${context.name} --url <url>\`.`
        : `Check the URL (\`hactl ctx describe ${context.name}\`) and the network, then try again.`
    );
  }
  if (response.status === 401) {
    throw new UnauthorizedError(
      `the token for context "${context.name}" was rejected (HTTP 401)`,
      `Ask the user to run \`hactl ctx token-set ${context.name}\`; do not try to store a token yourself.`
    );
  }
  if (!response.ok) {
    throw new HaError(
      `GET ${path} returned HTTP ${response.status}`,
      'Check the Home Assistant logs, then try again.'
    );
  }
  try {
    return await response.json();
  } catch {
    throw notHa(context, path);
  }
}

function notHa(context: ResolvedContext, path: string): HaError {
  return new HaError(
    `GET ${path} did not return what Home Assistant returns`,
    `Check that ${context.url} is the Home Assistant URL, not another service or a login page.`
  );
}

export async function getConfig(
  fetchFn: typeof fetch,
  context: ResolvedContext,
  token: Secret
): Promise<HaConfig> {
  const body = haConfig(await getJson(fetchFn, context, token, '/api/config'));
  if (body instanceof type.errors) {
    throw notHa(context, '/api/config');
  }
  return body;
}
