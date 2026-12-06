import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import { printJson, type HactlContext } from '../context.ts';
import { TimeoutError } from '../errors.ts';
import { hideSecrets, redactData, redactFields, redactState } from '../redact.ts';
import { compact } from '../resources.ts';
import { parseWindow } from '../window.ts';
import { listFlags, parseResult } from './get/read.ts';
import { withRecordedSession } from './recorded.ts';
import { checkTargets } from './service.ts';

const nullableText = 'string | null';

const logbookEntry = type({
  when: 'number',
  'name?': nullableText,
  'message?': nullableText,
  'entity_id?': 'string',
  'state?': nullableText,
  'domain?': 'string',
  'source?': nullableText,
  'context_id?': 'string',
  'context_user_id?': 'string',
  'context_event_type?': 'string',
  'context_domain?': 'string',
  'context_service?': 'string',
  'context_entity_id?': 'string',
  'context_name?': nullableText,
  'context_message?': nullableText,
  'context_state?': nullableText,
  'context_source?': nullableText,
  'run_id?': 'string'
});

const logbookEvents = logbookEntry.array();

interface LogbookFlags {
  readonly since?: string;
  readonly until?: string;
  readonly entity?: readonly string[];
  readonly device?: readonly string[];
  readonly context?: string;
  readonly limit?: number;
}

type Attributes = ReadonlyMap<string, Readonly<Record<string, unknown>>>;

const text = (value: string | null | undefined) => value ?? undefined;

const iso = (epoch: number) => new Date(epoch * 1000).toISOString();

/** HA's context_* fields become "cause"; context_user_id is the causing user. */
function causeOf(
  entry: typeof logbookEntry.infer,
  attributes: Attributes
): Record<string, unknown> | undefined {
  const service =
    entry.context_service === undefined
      ? undefined
      : `${entry.context_domain ?? ''}.${entry.context_service}`;
  const state =
    entry.context_state === undefined || entry.context_state === null
      ? undefined
      : redactState(
          entry.context_entity_id ?? '',
          entry.context_state,
          entry.context_entity_id === undefined
            ? undefined
            : attributes.get(entry.context_entity_id)
        );
  const cause = compact({
    event: entry.context_event_type,
    service,
    entity: entry.context_entity_id,
    name: text(entry.context_name),
    message: text(entry.context_message),
    state,
    source: text(entry.context_source),
    user: entry.context_user_id
  });
  return Object.keys(cause).length === 0 ? undefined : cause;
}

function mapEntry(
  entry: typeof logbookEntry.infer,
  attributes: Attributes
): Record<string, unknown> {
  const entity = entry.entity_id;
  const state =
    entry.state === undefined || entry.state === null || entity === undefined
      ? text(entry.state)
      : redactState(entity, entry.state, attributes.get(entity));
  return compact({
    time: iso(entry.when),
    name: text(entry.name),
    message: text(entry.message),
    entity,
    state,
    domain: entry.domain,
    source: text(entry.source),
    context: entry.context_id,
    run: entry.run_id,
    cause: causeOf(entry, attributes)
  });
}

export const logbookCommand = buildCommand<LogbookFlags, [], HactlContext>({
  docs: {
    brief: 'Read logbook entries over a time window',
    fullDescription: `Read logbook entries over a time window

Prints the logbook entries of the active context as a JSON array, oldest first,
or [] when Home Assistant returns no entries.
Each entry has "time" (ISO 8601 UTC) and, when Home Assistant gives them,
"name", "message", "entity", "state", "domain", "source", "context" and "run".
When Home Assistant names what caused the entry, "cause" holds "event",
"service" (<domain>.<service>), "entity", "name", "message", "state", "source"
and the causing "user" ID, as given.

--since and --until bound the window. Each accepts a duration (a whole number
with s, m, h or d, such as 30m or 7d) that far before now, a date like
2026-01-01 (its local midnight), or a date and time like 2026-01-01T08:00 —
local time unless it carries Z or an offset. The end defaults to now. Without
--since, the start is one hour before the end, so the default window is the
last hour. A value that cannot be read, a start in the future, or a
start not before the end fails with usage_error before connecting; the end may
be in the future.

--entity and --device are repeatable and limit the entries to those IDs; an
unknown one fails with not_found before the logbook is read. Home Assistant
matches --device only against entries it records with that device, such as
device events — not state changes of the device's entities; use --entity for
those.

--context <id> limits the entries to one Home Assistant event context, such as what one
automation run caused: read the run's "context" with \`hactl traces <id> last\`,
then pass it here. This is an HA event context, not a hactl connection profile.
Home Assistant applies the supplied filters.

--limit <n> keeps at most the newest n matching entries, still printed oldest
first; without it every entry in the window is printed. It bounds only the
output — Home Assistant still reads the whole window, so narrow --since/--until
or filter for large windows.

Sensors with a unit of measurement do not appear in the logbook; read their
values with \`hactl history\`. How far back the logbook reaches depends on the
recorder (purge_keep_days, 10 days by default). A window Home Assistant cannot
answer within 10 seconds fails with timeout; narrow the window or filter.

Only reads: nothing on the instance changes, no admin token or SSH is needed.
Credentials are printed as REDACTED, including states of password helpers; a
secret without a recognizable name or shape cannot be caught.

Replace the example IDs and context with ones from your instance.

  hactl logbook
  hactl logbook --since 2h --entity light.kitchen
  hactl logbook --since 1d --limit 20
  hactl logbook --since 2026-01-01T08:00 --until 2026-01-01T09:00
  hactl logbook --context 01JGFNKZ2GMEHB2BFZ2FAEXAMPLE`
  },
  parameters: {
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
      entity: {
        kind: 'parsed',
        parse: String,
        variadic: true,
        optional: true,
        brief: 'Entity ID to filter by (repeatable)',
        placeholder: 'id'
      },
      device: {
        kind: 'parsed',
        parse: String,
        variadic: true,
        optional: true,
        brief: 'Device ID for entries recorded against that device (repeatable)',
        placeholder: 'id'
      },
      context: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'Home Assistant event context ID to filter by',
        placeholder: 'id'
      },
      limit: {
        ...listFlags.limit,
        brief: 'Keep this many of the newest entries (positive whole number)',
        placeholder: 'n'
      }
    }
  },
  async func(flags) {
    const window = parseWindow(this.now(), flags);
    await withRecordedSession(this, async ({ session, token, read, current, secrets }) => {
      const attributes: Attributes = new Map(
        current.map((state) => [state.entity_id, state.attributes])
      );
      await checkTargets(
        read,
        {
          ...(flags.entity !== undefined ? { entity: flags.entity } : {}),
          ...(flags.device !== undefined ? { device: flags.device } : {})
        },
        token
      );
      const parameters: Record<string, unknown> = {
        start_time: window.start.toISOString(),
        end_time: window.end.toISOString()
      };
      if (flags.entity !== undefined) {
        parameters['entity_ids'] = flags.entity;
      }
      if (flags.device !== undefined) {
        parameters['device_ids'] = flags.device;
      }
      if (flags.context !== undefined) {
        parameters['context_id'] = flags.context;
      }
      let result: unknown;
      try {
        result = await session.send('logbook/get_events', parameters);
      } catch (error) {
        throw error instanceof TimeoutError
          ? new TimeoutError(
              error.message,
              'Narrow the window with --since/--until or filter with --entity, --device or --context.'
            )
          : error;
      }
      const output = parseResult(logbookEvents, result, 'logbook/get_events', token)
        .map((entry) => mapEntry(entry, attributes))
        .sort((a, b) => String(a['time']).localeCompare(String(b['time'])))
        .slice(flags.limit === undefined ? 0 : -flags.limit);
      printJson(
        this,
        redactData(
          redactFields(hideSecrets(output, secrets, token), new Set(['message']), token),
          token
        )
      );
    });
  }
});
