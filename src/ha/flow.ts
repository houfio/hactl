import {
  ConfigInvalidError,
  ConflictError,
  HaError,
  NotFoundError,
  UsageError
} from '../core/errors.ts';
import { isObject } from '../core/util.ts';
import type { ActiveContext } from '../local/active.ts';
import { type ConnectionEnv, getJson, withHa } from './http.ts';

const base = '/api/config/config_entries';

/** HA cancels a step when the connection closes, so allow time to approve a prompt on a device. */
const stepTimeoutMs = 120_000;

export function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(value);
}

export async function handlers(
  env: ConnectionEnv,
  active: ActiveContext,
  type?: 'helper' | 'integration'
) {
  const data = await getJson(
    env.fetch,
    active,
    `${base}/flow_handlers${type ? `?type=${type}` : ''}`,
    {
      onError: () => new HaError('Cannot list configuration handlers')
    }
  );
  if (!Array.isArray(data) || !data.every(identifier))
    throw new HaError('Invalid flow handler inventory');
  return new Set<string>(data);
}

export async function optionsDomain(env: ConnectionEnv, active: ActiveContext, id: string) {
  const entry = await withHa(
    env,
    async ({ read }) => (await read('configEntries')).find((e) => e.entry_id === id),
    active
  );
  if (!entry) throw new NotFoundError('Configuration entry not found');
  if (!entry.supports_options) throw new ConflictError('This entry does not offer options');
  if (!identifier(entry.domain)) throw new HaError('Invalid integration domain');
  return entry.domain;
}

export type Namespace = 'config' | 'options';
export interface FlowRef {
  readonly namespace: Namespace;
  readonly id: string;
}
export function parseRef(value: string): FlowRef {
  const parts = value.split(':');
  const [namespace, id] = parts;
  if (parts.length !== 2 || (namespace !== 'config' && namespace !== 'options') || !identifier(id))
    throw new UsageError('Expected config:<flow_id> or options:<flow_id>');
  return { namespace, id };
}

export function uncertain(cause?: unknown) {
  if (cause instanceof Error && cause.name === 'TimeoutError')
    return new HaError(
      'Flow outcome uncertain: no answer in time. Do not retry blindly.',
      'The step may have been waiting for approval on the device. Inspect hactl get integration or hactl get helper before continuing.'
    );
  return new HaError(
    'Flow outcome uncertain. Do not retry blindly.',
    'Inspect hactl get integration or hactl get helper before continuing.'
  );
}

export function unsupported(ref: FlowRef) {
  return new HaError(
    'Unsupported or sensitive configuration step',
    `If still pending, cancel with hactl flow abort ${ref.namespace}:${ref.id}.`
  );
}

export function invalidFields(
  ref: FlowRef,
  errors: unknown,
  names: string[],
  input?: Record<string, unknown>
) {
  const submitted = JSON.stringify(input ?? {});
  const fields = isObject(errors)
    ? Object.entries(errors)
        .slice(0, 12)
        .map(([name, value]) => {
          const field = names.includes(name) || name === 'base' ? name : 'field';
          const code =
            typeof value === 'string' &&
            /^[a-z][a-z0-9_]{0,63}$/.test(value) &&
            !submitted.includes(value)
              ? value
              : 'invalid';
          return `${field}: ${code}`;
        })
    : [];
  return new ConfigInvalidError(
    fields.join(', ') || 'Invalid form input',
    `Correct the form and use hactl flow submit ${ref.namespace}:${ref.id} --file <path|->.`
  );
}

type Request =
  | { action: 'start'; namespace: Namespace; handler: string }
  | { action: 'show' | 'abort'; ref: FlowRef }
  | { action: 'submit'; ref: FlowRef; input: Record<string, unknown>; names: string[] };

async function refusal(request: Request, response: Response) {
  if (response.status === 404)
    return new NotFoundError(
      request.action === 'start' ? 'Flow handler unavailable' : 'Flow not found or expired'
    );
  if (response.status === 400 && request.action === 'submit') {
    const payload: unknown = await response.json().catch(() => null);
    if (isObject(payload) && isObject(payload['errors']))
      return invalidFields(request.ref, payload['errors'], request.names, request.input);
  }
  if (response.status >= 500) return uncertain();
  return new HaError(
    `HA refused flow ${request.action} (HTTP ${response.status})`,
    'Check integration dependencies and permissions in Home Assistant.'
  );
}

const methods = { start: 'POST', show: 'GET', submit: 'POST', abort: 'DELETE' } as const;

export async function flowRequest(env: ConnectionEnv, active: ActiveContext, request: Request) {
  const target = request.action === 'start' ? request : request.ref;
  const route = target.namespace === 'options' ? 'options/flow' : 'flow';
  const path = `${base}/${route}${'id' in target ? `/${target.id}` : ''}`;
  const response = await getJson(env.fetch, active, path, {
    method: methods[request.action],
    body:
      request.action === 'start'
        ? { handler: request.handler }
        : 'input' in request
          ? request.input
          : undefined,
    onError: (r) => refusal(request, r),
    onMissingReply: uncertain,
    ...(request.action === 'abort' ? {} : { timeoutMs: stepTimeoutMs })
  });
  if (!isObject(response)) throw uncertain();
  return response;
}
