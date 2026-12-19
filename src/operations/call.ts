import { type } from 'arktype';
import { HaError, NotFoundError, TimeoutError, UsageError } from '../core/errors.ts';
import { getJson, parseResult, withHa, type ConnectionEnv } from '../ha/http.ts';
import {
  buildServiceData,
  checkTargets,
  inOrder,
  responseSupport,
  targetedEntities,
  type ServiceFlags,
  type ServiceId
} from '../kinds/service.ts';
import { resolveActiveContext, type ActiveContext } from '../local/active.ts';

export interface CallFlags extends ServiceFlags {
  readonly dryRun?: boolean;
  readonly response?: boolean;
}

const changedStates = type(
  { entity_id: 'string', state: 'string', 'attributes?': 'Record<string, unknown>' },
  '[]'
);

/** HA answers a rejected service call with a JSON `{"message": ...}` or bare "400: Bad Request". */
async function callRejected(response: Response, id: string): Promise<Error> {
  const text = await response.text().catch(() => '');
  try {
    const message = (JSON.parse(text) as Record<string, unknown>)['message'];
    if (typeof message === 'string') {
      return new HaError(message);
    }
  } catch {
    // Bare text status, e.g. "400: Bad Request" for a bad service or service data.
  }
  return new HaError(
    `the call was rejected (HTTP ${response.status})`,
    response.status === 400 ? `See \`hactl get service ${id}\` for its fields.` : undefined
  );
}

async function callService(
  context: { fetch: typeof fetch },
  active: ActiveContext,
  { domain, service }: ServiceId,
  data: Readonly<Record<string, unknown>>,
  wantsResponse: boolean
): Promise<unknown> {
  const id = `${domain}.${service}`;
  try {
    return await getJson(
      context.fetch,
      active,
      `/api/services/${domain}/${service}${wantsResponse ? '?return_response' : ''}`,
      {
        method: 'POST',
        body: data,
        onTimeout: 'timeout',
        onNotFound: () => {
          throw new NotFoundError(`service "${id}" does not exist`);
        },
        onError: (response) => callRejected(response, id)
      }
    );
  } catch (error) {
    if (error instanceof TimeoutError) {
      throw new TimeoutError(
        `the call was sent, but ${id} gave no answer within 10 seconds`,
        domain === 'homeassistant' && service === 'restart'
          ? 'The restart may still succeed: `hactl restart` waits for Home Assistant to come back.'
          : 'The service may still be running or have succeeded; use `hactl get entity` to check.'
      );
    }
    throw error;
  }
}

export async function runCall(
  context: ConnectionEnv & { fetch: typeof fetch },
  flags: CallFlags,
  service: ServiceId
) {
  if (flags.dryRun === true && flags.response === true) {
    throw new UsageError('--dry-run cannot be combined with --response');
  }
  const active = await resolveActiveContext(context, flags.dryRun === true ? 'read' : 'write');
  const data = buildServiceData(flags);
  const id = `${service.domain}.${service.service}`;
  return withHa(
    context,
    async ({ session, read }) => {
      const [support] = await inOrder([responseSupport(read, service), checkTargets(read, flags)]);
      // HA answers an unknown service with a bare HTTP 400; the service list is the check.
      if (support === undefined) {
        throw new NotFoundError(`service "${id}" does not exist`);
      }
      if (flags.dryRun === true) {
        const targeted = await targetedEntities(session, read, service.domain, data);
        return {
          service: id,
          ...(Object.keys(data).length === 0 ? {} : { data }),
          entities: [...targeted].sort()
        };
      }
      const wantsResponse = support === 'required' || flags.response === true;
      const body = await callService(context, active, service, data, wantsResponse);
      if (wantsResponse) {
        const response =
          body !== null && typeof body === 'object' && 'service_response' in body
            ? (body as Record<string, unknown>)['service_response']
            : body;
        return response;
      }
      const states = parseResult(changedStates, body, 'the service call');
      return states
        .map((entry) => ({
          id: entry.entity_id,
          state: entry.state,
          attributes: entry.attributes ?? {}
        }))
        .sort((a, b) => a.id.localeCompare(b.id));
    },
    active
  );
}
