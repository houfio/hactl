import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import { resolveActiveContext } from '../active.ts';
import { changedAttributes } from '../attributes.ts';
import type { HactlContext } from '../context.ts';
import { NotFoundError, TimeoutError, UsageError } from '../errors.ts';
import { collectSecrets, hideSecrets, hideStates, redactData, redactState } from '../redact.ts';
import { compact, states as stateList } from '../resources.ts';
import { parseDuration } from '../window.ts';
import { openHa } from '../ws.ts';
import { parseResult } from './get/read.ts';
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
  readonly timeout?: { readonly ms: number; readonly text: string };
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
    customUsage: ['--entity <entity> [--until <state>]', '--event <type> [--count <n>]'],
    fullDescription: `Stream live events as one JSON line each

\`hactl watch\` streams events from Home Assistant, one JSON object per line on
standard output (NDJSON), redacted like \`hactl get\`.

Without --event it streams state_changed; each line is
{ "time", "id", "from", "state", "attributes", "context", "parentContext" },
omitting a field with no value. "from" is the previous state, "attributes" only
the keys that changed (a removed key is null), "parentContext" the context that
caused it.

--entity, --device, --domain, --area, --floor and --label restrict the stream
and may be repeated; together they cover the union of matching entities. They
resolve once when the command starts, so entities created later are not
matched. --domain watches every <domain>.* entity, and an id, domain, area,
device, floor or label that exists nowhere fails not_found before subscribing.
Groups and scenes expand to their members. These filters apply to state_changed
only; combining them with --event is a usage_error.

--event <type> streams one event type instead; each line is
{ "time", "event", "data", "context", "parentContext" } with the raw event data.

The stream runs until interrupted (Ctrl+C) or until a bound ends it:
--count <n> stops after n printed lines, --timeout <duration> stops after that
long, and --until <state> stops successfully when a covered entity's printed
state equals <state> — checked once against the current state when the stream
starts and then against every event line. The first bound ends the stream:
--count 1 --until on exits after one line, and --count 5 --until on exits at
the fifth line or when the state turns on. A --timeout that expires while
--until is unmet fails timeout; already printed lines stay on standard output.
--until needs a target filter, takes a state (not a time), and compares the
state as printed — REDACTED for an entity whose state can hold a credential,
the same value \`hactl get entities --state\` would filter by.

A busy Home Assistant fires many events; watch a filter or bound, or expect a
long stream. A lost connection fails unreachable and keeps what was printed;
watch does not reconnect.

A line's "context" joins to \`hactl logbook --context\` and
\`hactl traces --context\` to see what caused a change. Only reads.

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
        brief: 'Watch only this entity (repeatable)',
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
        brief: 'Watch every entity whose id starts with <domain>. (repeatable)',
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
        brief: 'Stop after this many printed lines',
        parse: parseCount,
        placeholder: 'n',
        optional: true
      },
      timeout: {
        kind: 'parsed',
        brief: 'Stop after this long, such as 30s, 5m or 1h',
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
    let met = false;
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
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const read = readOnce(session);
      const targets: ServiceFlags = {
        ...(flags.entity !== undefined ? { entity: flags.entity } : {}),
        ...(flags.area !== undefined ? { area: flags.area } : {}),
        ...(flags.device !== undefined ? { device: flags.device } : {}),
        ...(flags.floor !== undefined ? { floor: flags.floor } : {}),
        ...(flags.label !== undefined ? { label: flags.label } : {})
      };
      await checkTargets(read, targets, token);
      const current = parseResult(stateList, await read('get_states'), 'get_states', token);
      const secrets = collectSecrets(current);
      let covered: Set<string> | undefined;
      if (!eventMode && filtered) {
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
          ids.forEach((id) => covered?.add(id));
        }
      }
      const emitLine = (line: Record<string, unknown>) => {
        if (ended) {
          return;
        }
        const printed = redactData(hideSecrets(hideStates(line), secrets, token), token) as Record<
          string,
          unknown
        >;
        try {
          this.process.stdout.write(`${JSON.stringify(printed)}\n`);
        } catch {
          finish();
          return;
        }
        lines += 1;
        if (flags.until !== undefined && printed['state'] === flags.until) {
          met = true;
          finish();
          return;
        }
        if (flags.count !== undefined && lines >= flags.count) {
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
            compact({
              time: e['time_fired'],
              event: e['event_type'] ?? flags.event,
              data: e['data'],
              context: e.context?.id,
              parentContext: e.context?.parent_id ?? undefined
            })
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
          compact({
            time: e.time_fired ?? newState?.['last_updated'],
            id,
            from:
              oldState === null ? undefined : redactState(id, oldState.state, oldState.attributes),
            state:
              newState === null ? undefined : redactState(id, newState.state, newState.attributes),
            attributes: diff !== undefined && Object.keys(diff).length > 0 ? diff : undefined,
            context: e.context?.id,
            parentContext: e.context?.parent_id ?? undefined
          })
        );
      };
      const buffered: unknown[] = [];
      let live = false;
      await session.subscribe(flags.event ?? 'state_changed', (event) => {
        if (live) {
          handleEvent(event);
        } else {
          buffered.push(event);
        }
      });
      session.keepAlive(30_000);
      const timeout = flags.timeout;
      if (timeout !== undefined) {
        timer = setTimeout(() => {
          if (flags.until !== undefined && !met) {
            fail(
              new TimeoutError(
                `"${flags.until}" was not reached within ${timeout.text}`,
                'Already printed lines stay on standard output.'
              )
            );
          } else {
            finish();
          }
        }, timeout.ms);
      }
      // Events that arrive while get_states runs are replayed in order afterwards.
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
          if (redactState(state.entity_id, state.state, state.attributes) === flags.until) {
            emitLine(
              compact({
                time: state.last_changed,
                id: state.entity_id,
                state: flags.until,
                context: state.context?.['id']
              })
            );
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
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      ended = true;
      offInterrupt();
      session.close();
    }
  }
});
