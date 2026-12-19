import { HaError, NotFoundError, UsageError } from '../core/errors.ts';
import { isObject } from '../core/util.ts';
import {
  type FlowRef,
  type Namespace,
  flowRequest,
  handlers,
  identifier,
  invalidFields,
  optionsDomain,
  parseRef,
  uncertain,
  unsupported
} from '../ha/flow.ts';
import type { ConnectionEnv } from '../ha/http.ts';
import { type ActiveContext, resolveActiveContext } from '../local/active.ts';
import { checkFields, formFields } from './flow-fields.ts';

export async function availableFlows(env: ConnectionEnv) {
  const active = await resolveActiveContext(env, 'read');
  const all = await handlers(env, active);
  const [helpers, integrations] = await Promise.allSettled([
    handlers(env, active, 'helper'),
    handlers(env, active, 'integration')
  ]);
  return [...all].sort().map((domain) => ({
    domain,
    type:
      helpers.status === 'fulfilled' && helpers.value.has(domain)
        ? 'helper'
        : integrations.status === 'fulfilled' && integrations.value.has(domain)
          ? 'integration'
          : undefined
  }));
}

export async function abortFlow(env: ConnectionEnv, id: string) {
  const ref = parseRef(id);
  const active = await resolveActiveContext(env, 'write');
  const result = await flowRequest(env, active, { action: 'abort', ref });
  if (result['message'] !== 'Flow aborted') throw uncertain();
  return { id, type: 'aborted' };
}

interface Target {
  namespace: Namespace;
  handler: string;
  domain: string;
}

async function targetFor(
  env: ConnectionEnv,
  active: ActiveContext,
  namespace: Namespace,
  handler: string
): Promise<Target> {
  if (namespace === 'options')
    return { namespace, handler, domain: await optionsDomain(env, active, handler) };
  if (!(await handlers(env, active)).has(handler))
    throw new NotFoundError('Unknown flow handler', 'See hactl flow available.');
  return { namespace, handler, domain: handler };
}

function decode(
  result: Record<string, unknown>,
  ref: FlowRef,
  target: Target,
  input?: Record<string, unknown>
) {
  const { namespace, handler, domain } = target;
  const type = result['type'];
  if (result['flow_id'] !== ref.id || result['handler'] !== handler)
    throw new HaError('Flow identity changed', 'Inspect hactl get integration before continuing.');
  if (type === 'abort') {
    const reason = result['reason'];
    throw new HaError(
      typeof reason === 'string' &&
        /^[a-z][a-z_]{0,63}$/.test(reason) &&
        !JSON.stringify(input ?? {}).includes(reason)
        ? `HA aborted the flow: ${reason}`
        : 'HA aborted the flow'
    );
  }
  const context = result['context'];
  if (
    (isObject(context) && context['source'] !== undefined && context['source'] !== 'user') ||
    ['reauth', 'reconfigure'].includes(String(result['step_id']))
  )
    throw unsupported(ref);
  if (type === 'create_entry') {
    const entry = result['result'];
    if (namespace === 'options') {
      if (entry != null && (!isObject(entry) || entry['entry_id'] !== handler)) throw uncertain();
      return { type: 'updated' as const, domain, configEntry: handler };
    }
    if (!isObject(entry) || !identifier(entry['entry_id']) || entry['domain'] !== domain)
      throw uncertain();
    return { type: 'created' as const, domain, configEntry: entry['entry_id'] };
  }
  const step = result['step_id'];
  if (!identifier(step)) throw unsupported(ref);
  const id = `${namespace}:${ref.id}`;
  if (type === 'menu') {
    const menuOptions = result['menu_options'];
    if (
      !Array.isArray(menuOptions) ||
      !menuOptions.length ||
      menuOptions.length > 256 ||
      !menuOptions.every(identifier)
    )
      throw unsupported(ref);
    return { id, domain, step, type, menuOptions } as const;
  }
  if (type === 'form') {
    const fields = formFields(result['data_schema'], ref);
    const errors = result['errors'];
    if (errors != null && (!isObject(errors) || Object.keys(errors).length))
      throw invalidFields(
        ref,
        errors,
        fields.map((field) => field.name),
        input
      );
    return { id, domain, step, type, fields } as const;
  }
  throw unsupported(ref);
}

export async function startFlow(env: ConnectionEnv, namespace: Namespace, handler: string) {
  if (!identifier(handler)) throw new UsageError('Expected a domain or entry ID');
  const active = await resolveActiveContext(env, 'write');
  const target = await targetFor(env, active, namespace, handler);
  const result = await flowRequest(env, active, { action: 'start', namespace, handler });
  const id = result['flow_id'];
  if (!identifier(id)) throw uncertain();
  return decode(result, { namespace, id }, target);
}

export async function resumeFlow(
  env: ConnectionEnv,
  ref: FlowRef,
  input?: Record<string, unknown>
) {
  const active = await resolveActiveContext(env, 'write');
  const result = await flowRequest(env, active, { action: 'show', ref });
  const handler = result['handler'];
  if (!identifier(handler) || result['flow_id'] !== ref.id) throw unsupported(ref);
  const target = await targetFor(env, active, ref.namespace, handler).catch(() => {
    throw unsupported(ref);
  });
  const current = decode(result, ref, target);
  if (!input || current.type === 'created' || current.type === 'updated') return current;
  if (current.type === 'menu') {
    const choice = input['next_step_id'];
    if (
      Object.keys(input).length !== 1 ||
      typeof choice !== 'string' ||
      !current.menuOptions.includes(choice)
    )
      throw new UsageError('Supply next_step_id from the current menu');
  } else checkFields(current.fields, input, ref);
  const names =
    current.type === 'form' ? current.fields.map((field) => field.name) : ['next_step_id'];
  const next = await flowRequest(env, active, { action: 'submit', ref, input, names });
  return decode(next, ref, target, input);
}
