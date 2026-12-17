import type { Command } from '@commander-js/extra-typings';
import type { HactlContext } from '../cli/context.ts';
import { collect, positiveInteger } from '../cli/flags.ts';
import { page } from '../cli/page.ts';
import { parseDuration } from '../core/window.ts';
import { watch } from '../operations/watch.ts';

export function addWatchCommand(parent: Command, ctx: HactlContext) {
  parent
    .command('watch')
    .usage(`[state selectors] [stop conditions]
       hactl watch --event <type> [--count <n>] [--timeout <duration>]`)
    .summary('Stream live events as one JSON line each')
    .configureHelp(
      page({
        notice: `Streams NDJSON until Ctrl+C or a closed pipe. Bound it with --count, --timeout or --until.`,
        examples: [
          `hactl watch --count 5`,
          `hactl watch --entity light.desk --until on --timeout 1m`,
          `hactl watch --event automation_triggered --count 1`
        ],
        details: `Without --event it streams state_changed. Each line is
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
"context" can be passed to \`hactl logbook --event-context\` or
\`hactl traces --event-context\`.`
      })
    )
    .optionsGroup('Events:')
    .option('--event <type>', 'Stream this event type instead of state changes')
    .optionsGroup('State selectors:')
    .option('--entity <entity_id>', 'Entity ID to watch (repeatable)', collect)
    .option('--device <device_id>', 'Watch entities of this device (repeatable)', collect)
    .option('--domain <domain>', 'Domain of entities to watch (repeatable)', collect)
    .option('--area <area_id>', 'Watch entities in this area (repeatable)', collect)
    .option('--floor <floor_id>', 'Watch entities on this floor (repeatable)', collect)
    .option('--label <label_id>', 'Watch entities with this label (repeatable)', collect)
    .optionsGroup('Stop conditions:')
    .option(
      '--count <n>',
      'Stop after this many printed lines (positive whole number)',
      positiveInteger('--count')
    )
    .option(
      '--timeout <duration>',
      'Stop after a positive duration in s, m, h or d, such as 30s',
      (input: string) => ({ ms: parseDuration('--timeout', input), text: input })
    )
    .option('--until <state>', 'With state selectors only: stop when an entity reaches this state')
    .action(async (flags) => {
      const interrupted = Promise.withResolvers<void>();
      const off = ctx.onInterrupt(() => interrupted.resolve());
      try {
        await watch(ctx, flags, Promise.race([ctx.stdoutClosed(), interrupted.promise]), (event) =>
          ctx.process.stdout.write(`${JSON.stringify(event)}\n`)
        );
      } finally {
        off();
      }
    });
}
