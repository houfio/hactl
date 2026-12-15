import { buildCommand } from '@stricli/core';
import { printJson, type HactlContext } from '../cli/context.ts';
import { listFlags } from '../cli/list.ts';
import { page } from '../cli/page.ts';
import { windowHelp } from '../core/window.ts';
import { history, type HistoryFlags } from '../operations/history.ts';

export const historyCommand = buildCommand<HistoryFlags, string[], HactlContext>({
  docs: {
    brief: 'Read recorded state changes of entities over a time window',
    fullDescription: page({
      notice: `Defaults to the last hour. For events and causes, use hactl logbook.`,
      examples: [
        `hactl history sensor.kitchen_temp`,
        `hactl history sensor.kitchen_temp --since 7d --attributes`,
        `hactl history sensor.kitchen_temp sensor.hall_temp --limit 5`
      ],
      details: `Prints a JSON array with one object per entity Home Assistant returns: an entity
"id" and a "changes" array, oldest first. Each change has "time" (ISO 8601 UTC)
and "state", plus "attributes" when requested and returned. An entity can be
absent even if its ID exists. No entities gives []. This covers continuous
sensors (ones with a unit of measurement) that \`hactl logbook\` omits.

By default Home Assistant filters for significant changes and attributes are
left out. --all-changes turns off that filter so attribute-only changes appear.
Use --attributes to see the recorded attributes. --limit <n> keeps at most the
newest n changes per entity. Home Assistant may add a change at the window
start to show the value at that time.

${windowHelp}

An unknown <entity-id> fails not_found before the history is read. How far back
history reaches depends on the recorder (purge_keep_days, 10 days by default).
A window Home Assistant cannot answer within 10 seconds fails timeout.`
    })
  },
  parameters: {
    positional: {
      kind: 'array',
      parameter: {
        brief: 'Entity ID whose history to read (repeatable)',
        parse: String,
        placeholder: 'entity-id'
      },
      minimum: 1
    },
    flags: {
      since: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'Window start: duration, date or date-time (default one hour before the end)',
        placeholder: 'time'
      },
      until: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'Window end: duration, date or date-time (default now)',
        placeholder: 'time'
      },
      allChanges: {
        kind: 'boolean',
        optional: true,
        brief: 'Also print changes that only altered attributes'
      },
      attributes: {
        kind: 'boolean',
        optional: true,
        brief: 'Include the attributes of each change'
      },
      limit: {
        ...listFlags.limit,
        brief: 'Keep this many of the newest changes per entity (positive whole number)',
        placeholder: 'n'
      }
    }
  },
  async func(flags, ...entityIds) {
    printJson(this, await history(this, flags, entityIds));
  }
});
