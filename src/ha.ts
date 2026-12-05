import { type } from 'arktype';
import { unauthorizedHint, type ActiveContext } from './active.ts';
import { causeMessage } from './cause.ts';
import { baseUrl, type ContextDefinition } from './contexts.ts';
import { HaError, UnauthorizedError, UnreachableError } from './errors.ts';
import { redactText } from './redact.ts';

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
  active: ActiveContext,
  path: string
): Promise<unknown> {
  const { context, token } = active;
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
      unauthorizedHint(active)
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

export async function getConfig(fetchFn: typeof fetch, active: ActiveContext): Promise<HaConfig> {
  const body = haConfig(await getJson(fetchFn, active, '/api/config'));
  if (body instanceof type.errors) {
    throw notHa(active.context, '/api/config');
  }
  return body;
}
