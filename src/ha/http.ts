import { type } from 'arktype';
import {
  AdminRequiredError,
  causeMessage,
  HaError,
  NotFoundError,
  TimeoutError,
  UnauthorizedError,
  UnreachableError
} from '../core/errors.ts';
import { isObject } from '../core/util.ts';
import {
  adminHint,
  resolveActiveContext,
  unauthorizedHint,
  type ActiveContext
} from '../local/active.ts';
import { baseUrl, type ContextDefinition } from '../local/contexts.ts';
import type { Schema } from '../local/json-file.ts';
import type { SessionEnv } from '../local/session.ts';
import {
  areaRegistry,
  configEntries,
  coreConfig,
  dashboardList,
  deviceRegistry,
  diagnosticsList,
  entityRegistry,
  entitySources,
  floorRegistry,
  labelRegistry,
  manifests,
  panels,
  recoveryConfig,
  repairIssues,
  services,
  states,
  type ReadName,
  type ReadResults
} from './schemas.ts';
import type { Connect } from './socket.ts';
import { openHa, type HaSession } from './websocket.ts';

const timeoutMs = 10_000;
const configPath = '/api/config';

/** Only the fields hactl reads; HA adds fields over time, so the rest is ignored. */
const haConfig = type({ version: 'string', state: 'string', components: 'string[]' });
export type HaConfig = typeof haConfig.infer;

interface JsonRequest {
  readonly method?: 'GET' | 'POST' | 'DELETE';
  readonly body?: unknown;
  readonly timeoutMs?: number;
  /** `timeout` for slow work, e.g. the config check. */
  readonly onTimeout?: 'unreachable' | 'timeout';
  /** An undefined result leaves the HTTP 404 unhandled. */
  readonly onNotFound?: (response: Response) => unknown | Promise<unknown>;
  /** Maps a failed response other than 401 to the thrown error. */
  readonly onError?: (response: Response) => Error | Promise<Error>;
  /** A stateful request may have succeeded despite a lost or unreadable reply. */
  readonly onMissingReply?: (cause?: unknown) => Error;
}

function describeCause(exc: unknown, ms: number): string {
  if (exc instanceof Error && exc.name === 'TimeoutError') {
    return `no answer within ${ms / 1000} seconds`;
  }
  return causeMessage(exc instanceof Error && exc.cause instanceof Error ? exc.cause : exc);
}

function transportError(
  exc: unknown,
  active: ActiveContext,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  url: string,
  ms: number,
  onTimeout: 'unreachable' | 'timeout'
): Error {
  const cause = describeCause(exc, ms);
  if (onTimeout === 'timeout' && exc instanceof Error && exc.name === 'TimeoutError') {
    return new TimeoutError(`${method} ${path} gave no answer within ${ms / 1000} seconds`);
  }
  return new UnreachableError(
    `cannot reach ${url}: ${cause}`,
    /redirect/i.test(cause)
      ? `Set the final URL with \`hactl context set ${active.context.name} --url <url>\`.`
      : undefined
  );
}

export async function getJson(
  fetchFn: typeof fetch,
  active: ActiveContext,
  path: string,
  request: JsonRequest = {}
): Promise<unknown> {
  const { context } = active;
  const { method = 'GET', body, timeoutMs: ms = timeoutMs, onTimeout = 'unreachable' } = request;
  const url = `${baseUrl(context)}${path}`;
  const failed = (exc: unknown) =>
    request.onMissingReply?.(exc) ?? transportError(exc, active, method, path, url, ms, onTimeout);
  const token = await active.bearer();
  let response: Response;
  try {
    response = await fetchFn(url, {
      method,
      headers: {
        Authorization: `Bearer ${token.reveal()}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' })
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      // A redirect could hand the token to another URL than the context's own.
      redirect: 'error',
      signal: AbortSignal.timeout(ms)
    });
  } catch (exc) {
    throw failed(exc);
  }
  if (response.status === 404 && request.onNotFound !== undefined) {
    const result = await request.onNotFound(response);
    if (result !== undefined) {
      return result;
    }
  }
  if (!response.ok) {
    // Checking the token itself has no other request to tell a refusal from a rejection.
    if (response.status === 401 && path === configPath) throw rejectedToken(active);
    throw response.status !== 401 && request.onError !== undefined
      ? await request.onError(response)
      : await refusedError(fetchFn, active, response, `${method} ${path}`);
  }
  let text: string;
  try {
    text = await response.text();
  } catch (exc) {
    throw failed(exc);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw request.onMissingReply?.() ?? notHa(context, path);
  }
}

/** The error for a response HA refused; `request` names what was asked. */
export async function refusedError(
  fetchFn: typeof fetch,
  active: ActiveContext,
  response: Response,
  request: string
): Promise<Error> {
  if (response.status !== 401)
    return new HaError(
      `${request} returned HTTP ${response.status}${await refusalMessage(response)}`
    );
  // A 401 while the token itself is accepted is an admin refusal.
  return (await tokenAccepted(fetchFn, active))
    ? new AdminRequiredError(`${request} needs an admin token`, adminHint(active))
    : rejectedToken(active);
}

const rejectedToken = (active: ActiveContext) =>
  new UnauthorizedError(
    `the token for context "${active.context.name}" was rejected (HTTP 401)`,
    unauthorizedHint(active)
  );

/** HA explains refusals in a JSON `message`; a body without one, or unreadable, adds nothing. */
async function refusalMessage(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    return isObject(body) && typeof body['message'] === 'string' ? `: ${body['message']}` : '';
  } catch {
    return '';
  }
}

function notHa(context: ContextDefinition, path: string): HaError {
  return new HaError(`${baseUrl(context)}${path} did not answer like Home Assistant`);
}

async function tokenAccepted(fetchFn: typeof fetch, active: ActiveContext): Promise<boolean> {
  try {
    await getConfig(fetchFn, active);
    return true;
  } catch {
    return false;
  }
}

const noDownload = Symbol('no diagnostics download');

/** The diagnostics download for an entry, or for one of its devices; a 404 is not_found. */
export async function getDiagnostics(
  fetchFn: typeof fetch,
  active: ActiveContext,
  entry: string,
  device?: string
): Promise<unknown> {
  const path =
    `/api/diagnostics/config_entry/${encodeURIComponent(entry)}` +
    (device === undefined ? '' : `/device/${encodeURIComponent(device)}`);
  const result = await getJson(fetchFn, active, path, { onNotFound: () => noDownload });
  if (result === noDownload) {
    throw new NotFoundError(`diagnostics for "${device ?? entry}" do not exist`);
  }
  return result;
}

export async function getConfig(fetchFn: typeof fetch, active: ActiveContext): Promise<HaConfig> {
  const body = haConfig(await getJson(fetchFn, active, configPath));
  if (body instanceof type.errors) {
    throw notHa(active.context, configPath);
  }
  return body;
}

export function parseResult<T>(schema: Schema<T>, data: unknown, command: string): T {
  const result = schema(data);
  if (result instanceof type.errors) {
    throw new HaError(`${command} returned an unexpected result: ${result.summary}`);
  }
  return result;
}

export type { ReadName };

type ReadResult<N extends ReadName> = ReadResults[N];

/** Sends `name`'s command once and returns its parsed result. */
export function readHa<N extends ReadName>(session: HaSession, name: N): Promise<ReadResult<N>> {
  const send = <T>(command: string, schema: Schema<T>, parameters?: Record<string, unknown>) =>
    session.send(command, parameters).then((data) => parseResult(schema, data, command));
  const result: Promise<unknown> = (() => {
    switch (name) {
      case 'states':
        return send('get_states', states);
      case 'entityRegistry':
        return send('config/entity_registry/list', entityRegistry);
      case 'deviceRegistry':
        return send('config/device_registry/list', deviceRegistry);
      case 'areaRegistry':
        return send('config/area_registry/list', areaRegistry);
      case 'floorRegistry':
        return send('config/floor_registry/list', floorRegistry);
      case 'labelRegistry':
        return send('config/label_registry/list', labelRegistry);
      case 'services':
        return send('get_services', services);
      case 'configEntries':
        return send('config_entries/get', configEntries);
      case 'helperEntries':
        return send('config_entries/get', configEntries, { type_filter: ['helper'] });
      case 'manifests':
        return send('manifest/list', manifests);
      case 'entitySources':
        return send('entity/source', entitySources);
      case 'repairIssues':
        return send('repairs/list_issues', repairIssues);
      case 'diagnostics':
        return send('diagnostics/list', diagnosticsList);
      case 'coreConfig':
        return send('get_config', coreConfig);
      case 'recoveryConfig':
        return send('get_config', recoveryConfig);
      case 'dashboardList':
        return send('lovelace/dashboards/list', dashboardList);
      case 'panels':
        return send('get_panels', panels);
    }
  })();
  return result as Promise<ReadResult<N>>;
}

export type HaReader = <N extends ReadName>(name: N) => Promise<ReadResult<N>>;

/** Execution guards and read-back must never reuse an inspection snapshot. */
export const freshReader =
  (session: HaSession): HaReader =>
  (name) =>
    readHa(session, name);

/** Parallel callers share a result only for the lifetime of this inspection. */
export function haReader(session: HaSession): HaReader {
  const sent = new Map<ReadName, Promise<unknown>>();
  return <N extends ReadName>(name: N): Promise<ReadResult<N>> => {
    let result = sent.get(name);
    if (result === undefined) {
      result = readHa(session, name);
      sent.set(name, result);
    }
    return result as Promise<ReadResult<N>>;
  };
}

export interface Ha {
  readonly session: HaSession;
  readonly active: ActiveContext;
  readonly read: HaReader;
}

export type ConnectionEnv = SessionEnv & { readonly connect: Connect };

/** Only reads may omit the active context. Writers resolve their intent before connecting. */
export async function withHa<T>(
  context: ConnectionEnv,
  use: (ha: Ha) => Promise<T>,
  active?: ActiveContext
): Promise<T> {
  const resolved = active ?? (await resolveActiveContext(context, 'read'));
  const session = await openHa(context.connect, resolved);
  try {
    return await use({
      session,
      active: resolved,
      read: haReader(session)
    });
  } finally {
    session.close();
  }
}
