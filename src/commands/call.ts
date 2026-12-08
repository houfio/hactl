import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import { resolveActiveContext } from '../active.ts';
import { changedAttributes, type Attributes } from '../attributes.ts';
import { printJson, type HactlContext } from '../context.ts';
import { NotFoundError, UsageError } from '../errors.ts';
import { parseResult, withHa } from '../ha.ts';
import { redactData, redactState } from '../redact.ts';
import type { Secret } from '../secret.ts';
import type { HaSession } from '../ws.ts';
import {
  buildServiceData,
  callForResponse,
  checkTargets,
  explain,
  inOrder,
  responseSupport,
  serviceFlags,
  serviceParameter,
  strings,
  targetedEntities,
  type ServiceFlags,
  type ServiceId
} from './service.ts';

const defaultWaitSeconds = 2;
// A longer delay would overflow the timer and fire at once.
const maxDelayMs = 2 ** 31 - 1;

interface CallFlags extends ServiceFlags {
  readonly dryRun?: boolean;
  readonly response?: boolean;
  readonly wait?: number;
}

const callResult = type({ context: { id: 'string' } });
const entityState = type({ state: 'string', 'attributes?': 'Record<string, unknown>' });
const nullableState = entityState.or('null');
const stateChange = type({
  data: {
    entity_id: 'string',
    'old_state?': nullableState,
    new_state: nullableState
  },
  context: { id: 'string' }
});

interface Change {
  readonly id: string;
  readonly state: string;
  readonly attributes?: unknown;
}

function parseWait(input: string): number {
  const seconds = Number(input);
  if (input.trim() === '' || !Number.isFinite(seconds) || seconds < 0) {
    throw new UsageError('--wait must be a number of seconds, 0 or more');
  }
  return seconds;
}

interface StateLog {
  readonly start: () => void;
  readonly events: readonly (typeof stateChange.infer)[];
}

/** Subscribes to state_changed; events before start() predate the call and are dropped. */
async function logStateChanges(session: HaSession): Promise<StateLog> {
  const events: (typeof stateChange.infer)[] = [];
  let started = false;
  await session.subscribe('state_changed', (event) => {
    const change = stateChange(event);
    if (!(change instanceof type.errors) && started) {
      events.push(change);
    }
  });
  return {
    start: () => {
      started = true;
    },
    events
  };
}

/** Calls the service and resolves with the changes seen until `seconds` after HA's reply. */
async function callAndWatch(
  session: HaSession,
  { domain, service }: ServiceId,
  data: Readonly<Record<string, unknown>>,
  seconds: number,
  targeted: ReadonlySet<string>,
  log: StateLog,
  token: Secret
): Promise<Change[]> {
  log.start();
  const reply = await session.send('call_service', { domain, service, service_data: data });
  const { context } = parseResult(callResult, reply, 'call_service', token);
  if (seconds > 0) {
    await session.wait(Math.min(seconds * 1000, maxDelayMs));
  }
  const changed = new Map<string, { before: Attributes; after: typeof entityState.infer }>();
  for (const event of log.events) {
    const { entity_id: id, old_state: old, new_state: state } = event.data;
    if (state !== null && (event.context.id === context.id || targeted.has(id))) {
      const before = changed.get(id)?.before ?? old?.attributes ?? {};
      changed.set(id, { before, after: state });
    }
  }
  return [...changed]
    .map(([id, { before, after }]): Change => {
      const attributes = changedAttributes(before, after.attributes ?? {});
      const summary = { id, state: redactState(id, after.state, after.attributes) };
      return Object.keys(attributes).length === 0
        ? summary
        : Object.assign(summary, { attributes });
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

export const callCommand = buildCommand<CallFlags, [ServiceId], HactlContext>({
  docs: {
    brief: 'Call a service and report observed state changes',
    fullDescription: `Call a service and report observed state changes

Calls a service ID (<domain>.<service>) on the active context without confirmation.
List services with \`hactl get services\`, and a service's fields with
\`hactl get services <id>\`. If Home Assistant marks the response as "required", use
\`hactl query\` instead; call refuses these services.

Targets: --entity, --area, --device, --floor and --label are repeatable and replace the same
key in --data. A target flag naming something that does not exist fails with not_found and
nothing is called. IDs in the --data JSON object are passed through without validation.
Use --entity all as the only --entity value to send the special all selector as a string.
Not every service accepts it.

Output: a JSON array of observed changes, sorted by entity ID. Each item has "id" and
"state", plus "attributes" if they differ between the old state of the first observed
event and the new state of the last one. Removed attributes are shown as null.
Changes are collected from the time the call is sent until --wait seconds after Home
Assistant replies (default ${defaultWaitSeconds}, capped at about 24.9 days).
[] means no change was seen in time, not that nothing changed.
A change counts when Home Assistant attributes it to this call or it is on a targeted
entity, including members of targeted groups and scenes. Unrelated changes on targeted
entities can appear; changes on other entities are missed unless attributed to the call.
Removed states are ignored. With --wait 0, only explicitly named entities and changes Home
Assistant attributes to the call count, even before the reply.

With --response, prints the service's response as JSON instead of collecting changes.
Use it for a service whose "response" is "optional", such as a script that returns data.
Home Assistant decides how to handle a response request for a service that does not
support one. --response cannot be combined with --wait.

With --dry-run, nothing is called. The targets and response requirement are checked as for a
real call, but a service not listed by Home Assistant is rejected without calling it.
It prints {"service", "data", "entities"}: the service ID, the data that would be sent
and the sorted entity IDs hactl resolves, including members of targeted groups and scenes.
"data" is omitted when empty. An empty "entities" array means hactl resolved no entity;
it does not predict how the service behaves without an explicit target.
--dry-run cannot be combined with --wait or --response.

Recognizable credentials in output and Home Assistant errors are printed as REDACTED;
a secret without a recognizable name or shape cannot be caught.

Home Assistant answers a call when the service is done. After 10 seconds without an answer
the command fails with timeout: the call was sent and may still succeed. This happens with
homeassistant.restart and with long scripts called as script.<name>; script.turn_on
returns at once.

Replace the example service and target IDs with ones from your instance.

  hactl call light.turn_on --area kitchen --data '{"brightness_pct": 50}'
  hactl call cover.open_cover --entity cover.garage --wait 30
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
      },
      wait: {
        kind: 'parsed',
        parse: parseWait,
        optional: true,
        brief: `Seconds to collect changes after Home Assistant replies (0 or more, default ${defaultWaitSeconds})`,
        placeholder: 'seconds'
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [serviceParameter]
    }
  },
  async func(flags, service) {
    if (flags.response === true && flags.wait !== undefined) {
      throw new UsageError('--wait cannot be combined with --response');
    }
    if (flags.dryRun === true && flags.wait !== undefined) {
      throw new UsageError('--dry-run cannot be combined with --wait');
    }
    if (flags.dryRun === true && flags.response === true) {
      throw new UsageError('--dry-run cannot be combined with --response');
    }
    const active = await resolveActiveContext(this);
    const data = buildServiceData(flags);
    const id = `${service.domain}.${service.service}`;
    await withHa(
      this,
      async ({ session, token, read }) => {
        try {
          const seconds = flags.wait ?? defaultWaitSeconds;
          const watching = flags.response !== true && flags.dryRun !== true;
          const [, , targeted, log] = await inOrder([
            responseSupport(read, service).then((support) => {
              if (support === 'required') {
                throw new UsageError(
                  `"${id}" requires a response`,
                  `Run it with \`hactl query ${id}\`.`
                );
              }
              if (support === undefined && flags.dryRun === true) {
                // HA would say this itself, but a dry run sends nothing.
                throw new NotFoundError(`service "${id}" does not exist`);
              }
            }),
            checkTargets(read, flags),
            flags.dryRun === true || (watching && seconds > 0)
              ? // Targeted entities' changes count even without the call's context, which HA drops after 5 seconds.
                targetedEntities(session, read, service.domain, data, token)
              : Promise.resolve(new Set(strings(data['entity_id']))),
            watching ? logStateChanges(session) : Promise.resolve(undefined)
          ]);
          let output: unknown;
          if (flags.dryRun === true) {
            const entities = [...targeted].sort();
            output = { service: id, ...(Object.keys(data).length === 0 ? {} : { data }), entities };
          } else if (flags.response === true) {
            output = await callForResponse(session, service, data, token);
          } else {
            output = await callAndWatch(
              session,
              service,
              data,
              seconds,
              targeted,
              log as StateLog,
              token
            );
          }
          printJson(this, redactData(output, token));
        } catch (error) {
          throw explain(service, error as Error);
        }
      },
      active
    );
  }
});
