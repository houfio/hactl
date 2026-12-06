import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import { resolveActiveContext } from '../active.ts';
import { printJson, type HactlContext } from '../context.ts';
import { TimeoutError } from '../errors.ts';
import { collectSecrets, hideSecrets, redactData, redactState } from '../redact.ts';
import { compact, states as stateList } from '../resources.ts';
import { parseWindow } from '../window.ts';
import { openHa } from '../ws.ts';
import { listFlags, parseResult } from './get/read.ts';
import { checkTargets, readOnce } from './service.ts';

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

const iso = (epoch: number) => new Date(epoch * 1000).toISOString();

export const historyCommand = buildCommand<HistoryFlags, string[], HactlContext>({
  docs: {
    brief: 'Read recorded state changes of entities over a time window',
    fullDescription: `Read recorded state changes of entities over a time window

Prints a JSON array with one object per entity returned by Home Assistant. Each
object has an entity "id" and a "changes" array, oldest first. Each change has
"time" (ISO 8601 UTC) and "state", plus "attributes" when requested and returned.
An entity can be absent even if its ID exists; if Home Assistant returns no
entities, the result is []. This covers continuous sensors — ones with a unit
of measurement — that Home Assistant omits from \`hactl logbook\`.

By default Home Assistant filters for significant changes, and attributes are
left out. --all-changes turns off that filter, so changes that only altered
attributes can also appear. Use --attributes to see the recorded attributes.
--limit <n> keeps at most the newest n changes per entity, with no limit by
default. Home Assistant may add a change at the window start to show the value
at that time.

--since and --until bound the window. Each accepts a duration (a whole number
with s, m, h or d, such as 30m or 7d) that far before now, a date like
2026-01-01 (its local midnight), or a date and time like 2026-01-01T08:00 —
local time unless it carries Z or an offset. The end defaults to now. Without
--since, the start is one hour before the end, so the default window is the
last hour. A value that cannot be read, a start in the future, or a
start not before the end fails with usage_error before connecting; the end may
be in the future.

An unknown <entity-id> fails with not_found before the history is read. How far
back the history reaches depends on the recorder (purge_keep_days, 10 days by
default). A window Home Assistant cannot answer within 10 seconds fails with
timeout; narrow the window or the entity list.

Only reads: nothing on the instance changes, no admin token or SSH is needed.
Credentials are printed as REDACTED, including states of password helpers; a
secret without a recognizable name or shape cannot be caught.

Replace the example IDs with ones from your instance.

  hactl history sensor.kitchen_temp
  hactl history sensor.kitchen_temp --since 7d --attributes
  hactl history sensor.kitchen_temp sensor.hall_temp --limit 5`
  },
  parameters: {
    positional: {
      kind: 'array',
      parameter: {
        brief: 'Entity ID whose history to read; repeatable',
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
    const active = await resolveActiveContext(this);
    const { token } = active;
    const session = await openHa(this.connect, active);
    try {
      const read = readOnce(session);
      // Read first so collectSecrets has every current secret before history is queried.
      const current = parseResult(stateList, await read('get_states'), 'get_states', token);
      const secrets = collectSecrets(current);
      const attributes = new Map(current.map((state) => [state.entity_id, state.attributes]));
      await checkTargets(read, { entity: entityIds }, token);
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
    } finally {
      session.close();
    }
  }
});
