import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../cli/context.ts';
import { UsageError } from '../core/errors.ts';
import { parseDuration } from '../core/window.ts';
import { watch, type WatchFlags } from '../operations/watch.ts';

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
--until needs a target filter. An already-satisfied --until prints one line and
exits 0. --timeout without --until exits 0 on expiry, with --until it fails
timeout. Printed lines are kept.

A lost connection fails with unreachable. Watch does not reconnect. A line's
"context" can be passed to \`hactl logbook --context\` or
\`hactl traces --context\`.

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
    const interrupted = Promise.withResolvers<void>();
    const off = this.onInterrupt(() => interrupted.resolve());
    try {
      await watch(this, flags, Promise.race([this.stdoutClosed(), interrupted.promise]), (event) =>
        this.process.stdout.write(`${JSON.stringify(event)}\n`)
      );
    } finally {
      off();
    }
  }
});
