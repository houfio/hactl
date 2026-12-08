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
import { haReader, parseResult } from '../ha.ts';
import {
  collectSecrets,
  hideSecrets,
  hideStates,
  redactData,
  redactKnownError,
  redactState
} from '../redact.ts';
import { compact } from '../resources.ts';
import { parseDuration, startDurationTimer } from '../window.ts';
import { openHa } from '../ws.ts';
import { adminHint } from './integration.ts';
import { checkTargets, targetedEntities, type ServiceFlags } from './service.ts';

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

/** The target filters resolved through extract_from_target: flag name -> target key. */
const targetKeys = [
  ['entity', 'entity_id'],
  ['device', 'device_id'],
  ['area', 'area_id'],
  ['floor', 'floor_id'],
  ['label', 'label_id']
] as const;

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

const targetFlag = (brief: string, placeholder: string) =>
  ({ kind: 'parsed', variadic: true, brief, parse: String, placeholder, optional: true }) as const;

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

Without --event it streams state_changed. Each line is
{ "time", "id", "from", "state", "attributes", "context", "parentContext" },
omitting fields with no value. "from" is the previous state. When both states
exist, "attributes" holds only the keys that changed (a removed key is null).

--entity, --device, --domain, --area, --floor and --label restrict the stream:
repeatable, union of matches, resolved once at start so entities created later
are not matched. Non-domain filters also include members of targeted groups and
scenes. --domain needs entities with a current state. Unknown targets fail
not_found before subscribing. These filters apply to state_changed only and
cannot combine with --event.

--event <type> streams one event type. Each line is
{ "time", "event", "data", "context", "parentContext" }. Event types outside
state_changed and the registry update events may need an admin token.

The stream ends on Ctrl+C, a closed stdout, or the first bound: --count <n>
after n printed lines, --timeout <duration> after that long (measured from
subscribing, any length), and --until <state> when a covered entity's printed
state equals it, checked once against the current state and then per line.
--until needs a target filter and matches redacted states such as REDACTED for
a password helper. An already-satisfied --until prints one line and exits 0.
--timeout without --until exits 0 on expiry, with --until it fails timeout.
Printed lines are kept.

A lost connection fails with unreachable. Watch does not reconnect. A line's
"context" can be passed to \`hactl logbook --context\` or
\`hactl traces --context\`.

Recognizable secrets print as REDACTED. Others may not.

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
      entity: targetFlag('Entity ID to watch (repeatable)', 'entity_id'),
      device: targetFlag('Watch entities of this device (repeatable)', 'device_id'),
      domain: targetFlag('Domain of entities to watch (repeatable)', 'domain'),
      area: targetFlag('Watch entities in this area (repeatable)', 'area_id'),
      floor: targetFlag('Watch entities on this floor (repeatable)', 'floor_id'),
      label: targetFlag('Watch entities with this label (repeatable)', 'label_id'),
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
      flags.domain !== undefined || targetKeys.some(([flag]) => flags[flag] !== undefined);
    if (eventMode && filtered) {
      throw new UsageError(
        '--entity, --device, --domain, --area, --floor and --label filter state_changed. They cannot be combined with --event'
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
      const read = haReader(session, token);
      const current = await read('states');
      secrets = collectSecrets(current);
      const targets: ServiceFlags = Object.fromEntries(
        targetKeys.flatMap(([flag]) => {
          const given = flags[flag];
          return given === undefined ? [] : [[flag, given]];
        })
      );
      await checkTargets(read, targets);
      let covered: Set<string> | undefined;
      if (filtered) {
        const data = Object.fromEntries(
          targetKeys.flatMap(([flag, key]) => {
            const given = flags[flag];
            return given === undefined ? [] : [[key, given]];
          })
        );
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
