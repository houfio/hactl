import type { Command } from '@commander-js/extra-typings';
import { printJson, type HactlContext } from '../cli/context.ts';
import { collect, positiveInteger } from '../cli/flags.ts';
import { page } from '../cli/page.ts';
import { windowHelp } from '../core/window.ts';
import { logbook } from '../operations/logbook.ts';

export function addLogbookCommand(parent: Command, ctx: HactlContext) {
  parent
    .command('logbook')
    .summary('Inspect activity by time or event context')
    .configureHelp(
      page({
        notice: `Defaults to the last hour. For continuous sensor values, use hactl history.`,
        examples: [
          `hactl logbook`,
          `hactl logbook --since yesterday --until today`,
          `hactl logbook --entity light.kitchen --since 24h`,
          `hactl logbook --device thermostat --limit 20`,
          `hactl logbook --event-context 01JR8YV3X5K9F2M7N1QWERTYUI`
        ],
        details: `Prints the logbook entries as a JSON array, oldest first,
or []. Each entry has "time" (ISO 8601 UTC) and, when Home Assistant gives them,
"name", "message", "entity", "state", "domain", "source", "context" and "run".
When it names a cause, "cause" holds "event", "service" (<domain>.<service>),
"entity", "name", "message", "state", "source" and the causing "user" ID.

${windowHelp}

--entity and --device are repeatable and limit the entries to those IDs. An
unknown one fails not_found before the logbook is read. --device matches only
entries Home Assistant records with that device, such as device events, not
state changes of its entities. Use --entity for those.

--event-context <id> limits entries to one Home Assistant event context, such as what
one automation run caused. Read the run's "context" with \`hactl traces <id>
last\` and pass it here. To investigate a logbook context, try
\`hactl traces --event-context <id> --summary\` if HA retained the run.
This is an event context, not a hactl profile.

--limit <n> keeps at most the newest n matching entries, still printed oldest
first. It bounds only the output: Home Assistant reads the whole window, so
narrow the window or filter for large spans.

Sensors with a unit of measurement do not appear in the logbook. Read them with
\`hactl history\`. How far back the logbook reaches depends on the recorder
(purge_keep_days, 10 days by default). A window Home Assistant cannot answer
within 10 seconds fails timeout.`
      })
    )
    .option('--since <time>', 'Window start: today, yesterday, duration, date or date-time')
    .option('--until <time>', 'Window end: today, yesterday, duration, date or date-time')
    .option('--entity <id>', 'Entity ID to filter by (repeatable)', collect)
    .option(
      '--device <id>',
      'Device ID for entries recorded against that device (repeatable)',
      collect
    )
    .option('--event-context <id>', 'Home Assistant event context ID to filter by')
    .option(
      '--limit <n>',
      'Keep this many of the newest entries (positive whole number)',
      positiveInteger('--limit')
    )
    .action(async (flags) => {
      printJson(ctx, await logbook(ctx, flags));
    });
}
