import { isDeepStrictEqual } from 'node:util';
import { type } from 'arktype';
import { AdminRequiredError, NotFoundError, TimeoutError, UsageError } from '../core/errors.ts';
import { compact } from '../core/util.ts';
import { startDurationTimer } from '../core/window.ts';
import { haReader, parseResult } from '../ha/http.ts';
import type { ConnectionEnv } from '../ha/http.ts';
import { openHa } from '../ha/websocket.ts';
import { checkTargets, targetedEntities, type ServiceFlags } from '../kinds/service.ts';
import { resolveActiveContext } from '../local/active.ts';
import { adminHint } from '../local/active.ts';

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

export interface WatchFlags {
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

export async function watch(
  context: ConnectionEnv,
  flags: WatchFlags,
  closed: Promise<void>,
  emit: (event: Record<string, unknown>) => void
) {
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
  const active = await resolveActiveContext(context);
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
  const connecting = openHa(context.connect, active);
  const session = await Promise.race([connecting, closed.then(() => undefined)]);
  if (session === undefined) {
    void connecting.then(
      (current) => current.close(),
      () => undefined
    );

    return;
  }
  let cancelTimer: (() => void) | undefined;
  try {
    const read = haReader(session);
    const current = await read('states');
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
      covered = await targetedEntities(session, read, 'homeassistant', data);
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
    const emitLine = (printed: Record<string, unknown>) => {
      if (ended) {
        return;
      }
      try {
        emit(printed);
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
          from: oldState?.state,
          state: newState?.state,
          attributes: diff !== undefined && Object.keys(diff).length > 0 ? diff : undefined,
          context: e.context?.id,
          parentContext: e.context?.parent_id ?? undefined
        })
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
      if (flags.event !== undefined && error instanceof AdminRequiredError) {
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
      const fresh = parseResult(currentStates, await session.send('get_states'), 'get_states');
      for (const state of fresh) {
        if (covered === undefined || !covered.has(state.entity_id)) {
          continue;
        }
        const printed = compact({
          time: state.last_changed,
          id: state.entity_id,
          state: state.state,
          context: state.context?.['id']
        });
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
  } finally {
    cancelTimer?.();
    ended = true;

    session.close();
  }
}

type Attributes = Readonly<Record<string, unknown>>;

/** Attributes that differ; one that was removed is `null`. */
function changedAttributes(before: Attributes, after: Attributes): Attributes {
  return Object.fromEntries(
    [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .filter((key) => !isDeepStrictEqual(before[key], after[key]))
      .map((key) => [key, after[key] ?? null])
  );
}
