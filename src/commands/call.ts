import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import { printJson, type HactlContext } from '../cli/context.ts';
import { HaError, NotFoundError, TimeoutError, UsageError } from '../cli/errors.ts';
import {
  buildServiceData,
  checkTargets,
  inOrder,
  responseSupport,
  serviceFlags,
  serviceParameter,
  targetedEntities,
  type ServiceFlags,
  type ServiceId
} from '../concepts/service.ts';
import { getJson, parseResult, withHa } from '../ha/http.ts';
import { resolveActiveContext, type ActiveContext } from '../local/active.ts';

interface CallFlags extends ServiceFlags {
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
    response.status === 400 ? `See \`hactl get services ${id}\` for its fields.` : undefined
  );
}

async function callService(
  context: HactlContext,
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
          : 'The service may still be running or have succeeded; use `hactl get entities` to check.'
      );
    }
    throw error;
  }
}

export const callCommand = buildCommand<CallFlags, [ServiceId], HactlContext>({
  docs: {
    brief: 'Call a service and print the reported state changes',
    fullDescription: `Call a service and print the reported state changes

Calls a service ID (<domain>.<service>) without confirmation. Find IDs with
\`hactl get services\`. A service Home Assistant marks as requiring a response,
such as weather.get_forecasts or calendar.get_events, is called and its
response data printed, as with --response. Reloading an integration is a
service call too: \`hactl call homeassistant.reload_config_entry\`.

--entity, --area, --device, --floor and --label replace the same key in --data.
A target naming nothing fails not_found before calling. IDs inside --data pass
through unchecked. A sole --entity all sends the special all selector as a
string (not every service accepts it).

Prints a JSON array of the states Home Assistant reports as changed while it
handled the call: "id", "state" and "attributes" exactly as Home Assistant
returns them, sorted by id. [] means nothing changed in that time. Changes a
device reports after Home Assistant answered are not included — wait for one
with \`hactl watch --entity <id> --until <state> --timeout <duration>\`.

--response prints the service's response JSON instead of changed states, for a
service whose "response" is "optional"; on a service that returns none it fails
ha_error with Home Assistant's message.

--dry-run calls nothing. It checks targets, then prints {"service", "data",
"entities"}: the ID, the data that would be sent and the resolved entity IDs
sorted, group and scene members included. "data" is omitted when empty.
--dry-run cannot combine with --response.

Home Assistant answers when the service is done. After 10 seconds without an
answer the command fails with timeout and the call may still succeed, as with
homeassistant.restart or a long script. For a restart, \`hactl restart\` waits
until Home Assistant runs again.

  hactl call light.turn_on --area kitchen --data '{"brightness_pct": 50}'
  hactl call light.turn_off --entity all --dry-run
  hactl call script.report --response`
  },
  parameters: {
    flags: {
      ...serviceFlags,
      dryRun: {
        kind: 'boolean',
        optional: true,
        brief: 'Print what the call would target without calling it'
      },
      response: {
        kind: 'boolean',
        optional: true,
        brief: "Print the service's response data instead of the changed states"
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [serviceParameter]
    }
  },
  async func(flags, service) {
    if (flags.dryRun === true && flags.response === true) {
      throw new UsageError('--dry-run cannot be combined with --response');
    }
    const active = await resolveActiveContext(this);
    const data = buildServiceData(flags);
    const id = `${service.domain}.${service.service}`;
    await withHa(
      this,
      async ({ session, read }) => {
        const [support] = await inOrder([
          responseSupport(read, service),
          checkTargets(read, flags)
        ]);
        // HA answers an unknown service with a bare HTTP 400; the service list is the check.
        if (support === undefined) {
          throw new NotFoundError(`service "${id}" does not exist`);
        }
        if (flags.dryRun === true) {
          const targeted = await targetedEntities(session, read, service.domain, data);
          printJson(this, {
            service: id,
            ...(Object.keys(data).length === 0 ? {} : { data }),
            entities: [...targeted].sort()
          });
          return;
        }
        const wantsResponse = support === 'required' || flags.response === true;
        const body = await callService(this, active, service, data, wantsResponse);
        if (wantsResponse) {
          const response =
            body !== null && typeof body === 'object' && 'service_response' in body
              ? (body as Record<string, unknown>)['service_response']
              : body;
          printJson(this, response);
          return;
        }
        const states = parseResult(changedStates, body, 'the service call');
        printJson(
          this,
          states
            .map((entry) => ({
              id: entry.entity_id,
              state: entry.state,
              attributes: entry.attributes ?? {}
            }))
            .sort((a, b) => a.id.localeCompare(b.id))
        );
      },
      active
    );
  }
});
