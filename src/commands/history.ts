import { type Command, Option } from '@commander-js/extra-typings';
import { printJson, type HactlContext } from '../cli/context.ts';
import { collect, positiveInteger } from '../cli/flags.ts';
import { page } from '../cli/page.ts';
import { windowHelp } from '../core/window.ts';
import { history, metrics } from '../operations/history.ts';

export function addHistoryCommand(parent: Command, ctx: HactlContext) {
  parent
    .command('history')
    .usage(`<id...> [state options] [window] [--limit <n>]
       hactl history <id...> --period <period> [metrics] [window] [--limit <n>]
       hactl history <id...> --summary [metrics] [window]`)
    .summary('Read recorded state changes or long-term statistics')
    .configureHelp(
      page({
        notice: `Defaults to the last hour, or 24 completed hours with --summary. Find statistic IDs using hactl get statistic.`,
        examples: [
          `hactl history sensor.kitchen_temp`,
          `hactl history sensor.kitchen_temp --since yesterday --until today`,
          `hactl history meter:import --summary`,
          `hactl history sensor.temp --since 7d --period hour --metric min --metric max`,
          `hactl history meter:import --since 365d --period month --metric change`,
          `hactl history sensor.kitchen_temp --since 7d --attributes`,
          `hactl history sensor.kitchen_temp sensor.hall_temp --limit 5`
        ],
        details: `Without --period or --summary, prints a JSON array with one object per entity Home Assistant returns: an entity
"id" and a "changes" array, oldest first. Each change has "time" (ISO 8601 UTC)
and "state", plus "attributes" when requested and returned. "state" is null if
Home Assistant recorded the change without one. An entity can be
absent even if its ID exists. No entities gives []. This covers continuous
sensors (ones with a unit of measurement) that \`hactl logbook\` omits.

By default Home Assistant filters for significant changes and attributes are
left out. --all-changes turns off that filter so attribute-only changes appear.
Use --attributes to see the recorded attributes. --limit <n> keeps at most the
newest n changes per entity. Home Assistant may add a change at the window
start to show the value at that time.

${windowHelp}

Both --period and --summary accept external and retired statistic IDs and require Recorder.
Raw history and 5minute statistics are
short-term (purge_keep_days, 10 days by default). Hourly and coarser statistics
are kept long-term. HA aligns calendar periods in its own timezone, so buckets
can extend beyond the window and the current one may be incomplete.

--period returns [{id, unit?, statistics}] in first-requested ID order. Each series has
oldest-first buckets with start and end (ISO 8601 UTC). No samples gives an
empty statistics array. --limit keeps the newest n per ID, not a smaller HA query.
--metric selects fields (repeatable, default all available): min and max
(extremes), mean (average), state (last reading), sum (cumulative total),
change (consumption during the period), lastReset (ISO 8601 UTC reset time).
Values are numbers except timestamps. Missing metrics are omitted; zero is kept.
--attributes and --all-changes are raw only. Invalid combinations fail usage_error.

--summary returns one hourly coverage report per ID. Do not supply --period or --limit.
With neither bound, use the last 24 completed UTC hours. Specifying either
bound restores the ordinary window rules.
start/end bound the query. unit is the display unit, storedUnit the Recorder
unit when known. first/last are observed bucket starts within [start,end),
not reading times. latest uses only the last observed bucket; all three are
omitted if empty. expected counts whole finished UTC hours. recorded counts
distinct buckets even when a metric is absent. missing and gaps (inclusive
start, exclusive end) reflect absence at query time, not a cause. excluded
identifies partial, open or future intervals. Zero expected hours prove nothing.
missingMetrics counts absent fields in recorded complete buckets. By default
it tracks mean/min/max for mean series and state/sum/change for sum series.
Explicit --metric fields count even if unsupported. latest still includes any
selected lastReset. Missing data is not zero consumption. Retention
and delayed ingestion can affect results.

An unknown ID fails not_found before samples are read.`,
        recovery:
          'If HA does not answer within 10 seconds (timeout), narrow the window or request fewer IDs.',
        related:
          'Use hactl get entity for raw history IDs, hactl get statistic for aggregates and hactl logbook for events and causes.'
      })
    )
    .argument('<id...>', 'Entity IDs, or statistic IDs with --period or --summary')
    .optionsGroup('State changes (default):')
    .option('--all-changes', 'Also print changes that only altered attributes')
    .option('--attributes', 'Include the attributes of each change')
    .optionsGroup('Statistics (choose one mode):')
    .addOption(
      new Option('--period <period>', 'Read HA statistics instead of state changes').choices([
        '5minute',
        'hour',
        'day',
        'week',
        'month',
        'year'
      ])
    )
    .option('--summary', 'Report hourly coverage and latest readings')
    .optionsGroup('Metrics (samples or summary):')
    .option('--metric <metric>', `Repeatable: ${metrics.join(', ')}`, collect)
    .optionsGroup('Time window:')
    .option('--since <time>', 'Window start: today, yesterday, duration, date or date-time')
    .option('--until <time>', 'Window end: today, yesterday, duration, date or date-time')
    .optionsGroup('Output:')
    .option(
      '--limit <n>',
      'Keep the newest n changes or samples per ID (positive integer; not with --summary)',
      positiveInteger('--limit')
    )
    .action(async (ids, flags) => {
      printJson(ctx, await history(ctx, flags, ids));
    });
}
