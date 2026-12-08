import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import { printJson, type HactlContext } from '../context.ts';
import { TimeoutError } from '../errors.ts';
import { parseResult } from '../ha.ts';
import { hideSecrets, redactData, redactState } from '../redact.ts';
import { compact } from '../resources.ts';
import { iso, parseWindow, windowHelp } from '../window.ts';
import { listFlags } from './get/read.ts';
import { withRecordedSession } from './recorded.ts';
import { checkTargets } from './service.ts';

// history/history_during_period always answers with the compressed state keys.
const historyChange = type({
  s: 'string',
  lu: 'number',
  'a?': 'unknown',
  'lc?': 'number'
});

const historyResult = type({ '[string]': historyChange.array() });

interface HistoryFlags {
  readonly since?: string;
  readonly until?: string;
  readonly allChanges?: boolean;
  readonly attributes?: boolean;
  readonly limit?: number;
}

export const historyCommand = buildCommand<HistoryFlags, string[], HactlContext>({
  docs: {
    brief: 'Read recorded state changes of entities over a time window',
    fullDescription: `Read recorded state changes of entities over a time window

Prints a JSON array with one object per entity Home Assistant returns: an entity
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
A window Home Assistant cannot answer within 10 seconds fails timeout.

Recognizable secrets print as REDACTED, states of password helpers included.
Others may not.

  hactl history sensor.kitchen_temp
  hactl history sensor.kitchen_temp --since 7d --attributes
  hactl history sensor.kitchen_temp sensor.hall_temp --limit 5`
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
    const window = parseWindow(this.now(), flags);
    await withRecordedSession(this, async ({ session, token, read, current, secrets }) => {
      const attributes = new Map(current.map((state) => [state.entity_id, state.attributes]));
      await checkTargets(read, { entity: entityIds });
      const parameters: Record<string, unknown> = {
        start_time: window.start.toISOString(),
        end_time: window.end.toISOString(),
        entity_ids: entityIds,
        significant_changes_only: !flags.allChanges,
        minimal_response: flags.attributes !== true,
        no_attributes: flags.attributes !== true
      };
      let result: unknown;
      try {
        result = await session.send('history/history_during_period', parameters);
      } catch (error) {
        throw error instanceof TimeoutError
          ? new TimeoutError(
              error.message,
              'Narrow the window with --since/--until or pass fewer entity IDs.'
            )
          : error;
      }
      const output = Object.entries(
        parseResult(historyResult, result, 'history/history_during_period', token)
      ).map(([id, states]) => ({
        id,
        changes: states
          .map((change) =>
            compact({
              time: iso(change.lu),
              state: redactState(id, change.s, attributes.get(id)),
              attributes: flags.attributes === true ? change.a : undefined
            })
          )
          .slice(flags.limit === undefined ? 0 : -flags.limit)
      }));
      printJson(this, redactData(hideSecrets(output, secrets, token), token));
    });
  }
});
