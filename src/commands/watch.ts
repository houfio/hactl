import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import { resolveActiveContext } from '../active.ts';
import { changedAttributes } from '../attributes.ts';
import type { HactlContext } from '../context.ts';
import {
  AdminRequiredError,
  HaCommandError,
  NotFoundError,
  TimeoutError,
  UsageError
} from '../errors.ts';
import {
  collectSecrets,
  hideSecrets,
  hideStates,
  redactData,
  redactKnownError,
  redactState
} from '../redact.ts';
import { compact, states as stateList } from '../resources.ts';
import { parseDuration, startDurationTimer } from '../window.ts';
import { openHa } from '../ws.ts';
import { parseResult } from './get/read.ts';
import { adminHint } from './integration.ts';
import { checkTargets, readOnce, targetedEntities, type ServiceFlags } from './service.ts';

const currentStates = type({
  entity_id: 'string',
  state: 'string',
  attributes: 'Record<string, unknown>',
  'last_changed?': 'string',
  'context?': 'Record<string, unknown>'
}).array();

const stateBody = type({
  'entity_id?': 'string',
  state: 'string',
  'attributes?': 'Record<string, unknown>',
  'last_changed?': 'string',
  'last_updated?': 'string'
}).or('null');

const stateEvent = type({
  'time_fired?': 'string',
  'data?': {
    entity_id: 'string',
    'old_state?': stateBody,
    'new_state?': stateBody
  },
  'context?': { 'id?': 'string', 'parent_id?': 'string | null' }
});

const haEvent = type({
  'event_type?': 'string',
  'data?': 'unknown',
  'time_fired?': 'string',
  'context?': { 'id?': 'string', 'parent_id?': 'string | null' }
});

interface WatchFlags {
  readonly event?: string;
  readonly entity?: readonly string[];
  readonly device?: readonly string[];
  readonly domain?: readonly string[];
  readonly area?: readonly string[];
  readonly floor?: readonly string[];
  readonly label?: readonly string[];
  readonly count?: number;
  readonly timeout?: { readonly ms: bigint; readonly text: string };
  readonly until?: string;
}

const parseCount = (input: string): number => {
  const count = Number(input);
  if (!/^\d+$/.test(input) || !Number.isSafeInteger(count) || count < 1) {
    throw new UsageError('--count must be a whole number, 1 or more');
  }
  return count;
};

export const watchCommand = buildCommand<WatchFlags, [], HactlContext>({
  docs: {
    brief: 'Stream live events as one JSON line each',
    customUsage: [
      '[target filters] [--until <state>] [--count <n>] [--timeout <duration>]',
      '--event <type> [--count <n>] [--timeout <duration>]'
    ],
    fullDescription: `Stream live events as one JSON line each

\`hactl watch\` streams events from Home Assistant, one JSON object per line on
standard output (NDJSON).

Without --event it streams state_changed; each line is
{ "time", "id", "from", "state", "attributes", "context", "parentContext" },
omitting fields with no value. "from" is the previous state. When both states
exist, "attributes" contains only the keys that changed (a removed key is
null). "parentContext" is the parent of this event's context.

--entity, --device, --domain, --area, --floor and --label restrict the stream
and may be repeated; together they cover the union of matching entities. They
resolve once when the command starts, so entities created later are not
matched. --domain matches entities with a current state in that domain. The
other target filters also include members of targeted groups and scenes. An
unknown target or a domain with no current entities fails with not_found before
subscribing. These filters apply to state_changed only; combining them with
--event is a usage_error.

--event <type> streams one event type instead; each line is
{ "time", "event", "data", "context", "parentContext" }, omitting fields with no
value. "data" contains the event payload with recognizable secrets redacted.
Event types other than state_changed and Home Assistant's registry update
events may need an admin token.

The stream runs until interrupted (Ctrl+C), the reader closes standard output,
or a bound ends it:
--count <n> stops after n printed lines, --timeout <duration> stops after that
long, and --until <state> stops successfully when a covered entity's printed
state equals <state> — checked once against the current state when the stream
starts and then against every event line. If a current state already matches,
watch prints one line with "id", "state" and, when available, "time" and
"context", then exits. The first bound ends the stream:
--count 1 --until on exits after one line, and --count 5 --until on exits at
the fifth line or when the state turns on. --until needs a target filter, takes
a state (not a time), and matches redacted states, such as REDACTED for a password
helper.

--timeout starts after subscribing. Use a positive whole number followed by
s, m, h or d; durations over 2,147,483 seconds (about 24.9 days) can expire
immediately. Without --until, expiry exits successfully. If --until is unmet,
expiry fails with timeout; already printed lines stay on standard output.

A busy Home Assistant fires many events; use filters or bounds to limit the
stream. A lost connection fails with unreachable and keeps what was printed;
watch does not reconnect.

Pass a line's "context" to \`hactl logbook --context\` to look up recorded
entries or to \`hactl traces --context\` to look for a stored run. Only reads:
nothing on the instance changes and SSH is not used.

Credentials are printed as REDACTED, including states of password helpers; a
secret without a recognizable name or shape cannot be caught.

Replace the example IDs with ones from your instance.

  hactl watch
  hactl watch --entity light.kitchen --until on
  hactl watch --entity sensor.flood --until wet --timeout 10m
  hactl watch --area kitchen --count 20
  hactl watch --domain light
  hactl watch --event automation_triggered`
  },
  parameters: {
    flags: {
      event: {
        kind: 'parsed',
        brief: 'Stream this event type instead of state_changed',
        parse: String,
        placeholder: 'type',
        optional: true
      },
      entity: {
        kind: 'parsed',
        variadic: true,
        brief: 'Entity ID to watch (repeatable)',
        parse: String,
        placeholder: 'entity_id',
        optional: true
      },
      device: {
        kind: 'parsed',
        variadic: true,
        brief: 'Watch entities of this device (repeatable)',
        parse: String,
        placeholder: 'device_id',
        optional: true
      },
      domain: {
        kind: 'parsed',
        variadic: true,
        brief: 'Domain of entities to watch (repeatable)',
        parse: String,
        placeholder: 'domain',
        optional: true
      },
      area: {
        kind: 'parsed',
        variadic: true,
        brief: 'Watch entities in this area (repeatable)',
        parse: String,
        placeholder: 'area_id',
        optional: true
      },
      floor: {
        kind: 'parsed',
        variadic: true,
        brief: 'Watch entities on this floor (repeatable)',
        parse: String,
        placeholder: 'floor_id',
        optional: true
      },
      label: {
        kind: 'parsed',
        variadic: true,
        brief: 'Watch entities with this label (repeatable)',
        parse: String,
        placeholder: 'label_id',
        optional: true
      },
      count: {
        kind: 'parsed',
        brief: 'Stop after this many printed lines (positive whole number)',
        parse: parseCount,
        placeholder: 'n',
        optional: true
      },
      timeout: {
        kind: 'parsed',
        brief: 'Stop after a positive duration in s, m, h or d, such as 30s',
        parse: (input: string) => ({ ms: parseDuration('--timeout', input), text: input }),
        placeholder: 'duration',
        optional: true
      },
      until: {
        kind: 'parsed',
        brief: 'Stop successfully when a covered entity reaches this state',
        parse: String,
        placeholder: 'state',
        optional: true
      }
    }
  },
  async func(this: HactlContext, flags) {
    const eventMode = flags.event !== undefined;
    const filtered =
      flags.entity !== undefined ||
      flags.device !== undefined ||
      flags.domain !== undefined ||
      flags.area !== undefined ||
      flags.floor !== undefined ||
      flags.label !== undefined;
    if (eventMode && filtered) {
      throw new UsageError(
        '--entity, --device, --domain, --area, --floor and --label filter state_changed; they cannot be combined with --event'
      );
    }
    if (flags.until !== undefined && eventMode) {
      throw new UsageError('--until waits for a state and cannot be combined with --event');
    }
    if (flags.until !== undefined && !filtered) {
      throw new UsageError('--until needs a target filter such as --entity');
    }
    const active = await resolveActiveContext(this);
    const { token } = active;
    let ended = false;
    let lines = 0;
    const done = Promise.withResolvers<void>();
    const finish = () => {
      if (!ended) {
        ended = true;
        done.resolve();
      }
    };
    const fail = (error: Error) => {
      if (!ended) {
        ended = true;
        done.reject(error);
      }
    };
    const interrupted = Promise.withResolvers<void>();
    const offInterrupt = this.onInterrupt(() => interrupted.resolve());
    const closed = Promise.race([this.stdoutClosed(), interrupted.promise]);
    const connecting = openHa(this.connect, active);
    const session = await Promise.race([connecting, closed.then(() => undefined)]);
    if (session === undefined) {
      void connecting.then(
        (current) => current.close(),
        () => undefined
      );
      offInterrupt();
      return;
    }
    let cancelTimer: (() => void) | undefined;
    let secrets: ReadonlySet<string> = new Set();
    try {
      const read = readOnce(session);
      const current = parseResult(stateList, await read('get_states'), 'get_states', token);
      secrets = collectSecrets(current);
      const targets: ServiceFlags = {
        ...(flags.entity !== undefined ? { entity: flags.entity } : {}),
        ...(flags.area !== undefined ? { area: flags.area } : {}),
        ...(flags.device !== undefined ? { device: flags.device } : {}),
        ...(flags.floor !== undefined ? { floor: flags.floor } : {}),
        ...(flags.label !== undefined ? { label: flags.label } : {})
      };
      await checkTargets(read, targets, token);
      let covered: Set<string> | undefined;
      if (filtered) {
        const data: Record<string, readonly string[]> = {};
        for (const [given, key] of [
          [flags.entity, 'entity_id'],
          [flags.area, 'area_id'],
          [flags.device, 'device_id'],
          [flags.floor, 'floor_id'],
          [flags.label, 'label_id']
        ] as const) {
          if (given !== undefined) {
            data[key] = given;
          }
        }
        covered = await targetedEntities(session, read, 'homeassistant', data, token);
        for (const domain of flags.domain ?? []) {
          const ids = current
            .map((state) => state.entity_id)
            .filter((id) => id.startsWith(`${domain}.`));
          if (ids.length === 0) {
            throw new NotFoundError(`domain "${domain}" does not exist`);
          }
          for (const id of ids) {
            covered.add(id);
          }
        }
      }
      const renderLine = (line: Record<string, unknown>) =>
        redactData(hideSecrets(hideStates(line), secrets, token), token) as Record<string, unknown>;
      const emitLine = (printed: Record<string, unknown>) => {
        if (ended) {
          return;
        }
        try {
          this.process.stdout.write(`${JSON.stringify(printed)}\n`);
        } catch {
          finish();
          return;
        }
        lines += 1;
        if (
          (flags.until !== undefined && printed['state'] === flags.until) ||
          (flags.count !== undefined && lines >= flags.count)
        ) {
          finish();
        }
      };
      const handleEvent = (event: unknown) => {
        if (eventMode) {
          const e = haEvent(event);
          if (e instanceof type.errors) {
            return;
          }
          emitLine(
            renderLine(
              compact({
                time: e['time_fired'],
                event: e['event_type'] ?? flags.event,
                data: e['data'],
                context: e.context?.id,
                parentContext: e.context?.parent_id ?? undefined
              })
            )
          );
          return;
        }
        const e = stateEvent(event);
        if (e instanceof type.errors || e.data === undefined) {
          return;
        }
        const id = e.data.entity_id;
        if (covered !== undefined && !covered.has(id)) {
          return;
        }
        const oldState = e.data.old_state ?? null;
        const newState = e.data.new_state ?? null;
        const diff =
          oldState !== null && newState !== null
            ? changedAttributes(oldState.attributes ?? {}, newState.attributes ?? {})
            : undefined;
        emitLine(
          renderLine(
            compact({
              time: e.time_fired ?? newState?.['last_updated'],
              id,
              from:
                oldState === null
                  ? undefined
                  : redactState(id, oldState.state, oldState.attributes),
              state:
                newState === null
                  ? undefined
                  : redactState(id, newState.state, newState.attributes),
              attributes: diff !== undefined && Object.keys(diff).length > 0 ? diff : undefined,
              context: e.context?.id,
              parentContext: e.context?.parent_id ?? undefined
            })
          )
        );
      };
      const buffered: unknown[] = [];
      let live = false;
      try {
        await session.subscribe(flags.event ?? 'state_changed', (event) => {
          if (live) {
            handleEvent(event);
          } else {
            buffered.push(event);
          }
        });
      } catch (error) {
        if (
          flags.event !== undefined &&
          error instanceof HaCommandError &&
          error.haCode === 'unauthorized'
        ) {
          throw new AdminRequiredError(
            `Home Assistant refused to stream "${flags.event}" events: event types outside its allowlist need an admin token`,
            adminHint(active)
          );
        }
        throw error;
      }
      session.keepAlive(30_000);
      const timeout = flags.timeout;
      if (timeout !== undefined) {
        cancelTimer = startDurationTimer(timeout.ms, () => {
          if (flags.until !== undefined) {
            fail(
              new TimeoutError(
                `"${flags.until}" was not reached within ${timeout.text}`,
                'Check the target with `hactl get entities` or try a longer --timeout.'
              )
            );
          } else {
            finish();
          }
        });
      }
      // Buffer events until the initial state check completes.
      if (flags.until !== undefined) {
        const fresh = parseResult(
          currentStates,
          await session.send('get_states'),
          'get_states',
          token
        );
        for (const state of fresh) {
          if (covered === undefined || !covered.has(state.entity_id)) {
            continue;
          }
          const printed = renderLine(
            compact({
              time: state.last_changed,
              id: state.entity_id,
              state: redactState(state.entity_id, state.state, state.attributes),
              context: state.context?.['id']
            })
          );
          if (printed['state'] === flags.until) {
            emitLine(printed);
            break;
          }
        }
      }
      live = true;
      for (const event of buffered) {
        handleEvent(event);
      }
      buffered.length = 0;
      await Promise.race([done.promise, closed, session.lost()]);
    } catch (error) {
      throw redactKnownError(error, secrets, token);
    } finally {
      cancelTimer?.();
      ended = true;
      offInterrupt();
      session.close();
    }
  }
});
