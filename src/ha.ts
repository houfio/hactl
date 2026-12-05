import { type } from 'arktype';
import { causeMessage } from './cause.ts';
import { baseUrl, type ContextDefinition } from './contexts.ts';
import { HaError, UnauthorizedError, UnreachableError } from './errors.ts';
import { redactText } from './redact.ts';
import type { Secret } from './secret.ts';

const timeoutMs = 10_000;

/** Only the fields hactl reads; HA adds fields over time, so the rest is ignored. */
export const haConfig = type({ version: 'string', state: 'string', components: 'string[]' });
export type HaConfig = typeof haConfig.infer;

function describeCause(exc: unknown): string {
  if (exc instanceof Error && exc.name === 'TimeoutError') {
    return `no answer within ${timeoutMs / 1000} seconds`;
  }
  return causeMessage(exc instanceof Error && exc.cause instanceof Error ? exc.cause : exc);
}

/** GETs `path` from the context's HA and returns the parsed JSON body. */
async function getJson(
  fetchFn: typeof fetch,
  context: ContextDefinition,
  token: Secret,
  path: string
): Promise<unknown> {
  const url = `${baseUrl(context)}${path}`;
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
      `cannot reach ${url}: ${redactText(cause, token)}`,
      /redirect/i.test(cause)
        ? `Set the final URL with \`hactl ctx set ${context.name} --url <url>\`.`
        : undefined
    );
  }
  if (response.status === 401) {
    throw new UnauthorizedError(
      `the token for context "${context.name}" was rejected (HTTP 401)`,
      `Store a new token with \`hactl ctx token-set ${context.name}\`.`
    );
  }
  if (!response.ok) {
    throw new HaError(`GET ${path} returned HTTP ${response.status}`);
  }
  let body: string;
  try {
    body = await response.text();
  } catch (exc) {
    throw new UnreachableError(`cannot reach ${url}: ${describeCause(exc)}`);
  }
  try {
    return JSON.parse(body);
  } catch {
    throw notHa(context, path);
  }
}

function notHa(context: ContextDefinition, path: string): HaError {
  return new HaError(`${baseUrl(context)}${path} did not answer like Home Assistant`);
}

export async function getConfig(
  fetchFn: typeof fetch,
  context: ContextDefinition,
  token: Secret
): Promise<HaConfig> {
  const body = haConfig(await getJson(fetchFn, context, token, '/api/config'));
  if (body instanceof type.errors) {
    throw notHa(context, '/api/config');
  }
  return body;
}
