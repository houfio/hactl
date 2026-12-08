import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import { printJson, type HactlContext } from '../context.ts';
import { TimeoutError } from '../errors.ts';
import { parseResult } from '../ha.ts';
import { hideSecrets, redactData, redactFields, redactState } from '../redact.ts';
import { compact, nullableText } from '../resources.ts';
import { iso, parseWindow, windowHelp } from '../window.ts';
import { listFlags } from './get/read.ts';
import { withRecordedSession } from './recorded.ts';
import { checkTargets } from './service.ts';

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
    name: entry.context_name ?? undefined,
    message: entry.context_message ?? undefined,
    state,
    source: entry.context_source ?? undefined,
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
      ? (entry.state ?? undefined)
      : redactState(entity, entry.state, attributes.get(entity));
  return compact({
    time: iso(entry.when),
    name: entry.name ?? undefined,
    message: entry.message ?? undefined,
    entity,
    state,
    domain: entry.domain,
    source: entry.source ?? undefined,
    context: entry.context_id,
    run: entry.run_id,
    cause: causeOf(entry, attributes)
  });
}

export const logbookCommand = buildCommand<LogbookFlags, [], HactlContext>({
  docs: {
    brief: 'Read logbook entries over a time window',
    fullDescription: `Read logbook entries over a time window

Prints the logbook entries as a JSON array, oldest first,
or []. Each entry has "time" (ISO 8601 UTC) and, when Home Assistant gives them,
"name", "message", "entity", "state", "domain", "source", "context" and "run".
When it names a cause, "cause" holds "event", "service" (<domain>.<service>),
"entity", "name", "message", "state", "source" and the causing "user" ID.

${windowHelp}

--entity and --device are repeatable and limit the entries to those IDs. An
unknown one fails not_found before the logbook is read. --device matches only
entries Home Assistant records with that device, such as device events, not
state changes of its entities. Use --entity for those.

--context <id> limits entries to one Home Assistant event context, such as what
one automation run caused. Read the run's "context" with \`hactl traces <id>
last\` and pass it here. This is an event context, not a hactl profile.

--limit <n> keeps at most the newest n matching entries, still printed oldest
first. It bounds only the output: Home Assistant reads the whole window, so
narrow the window or filter for large spans.

Sensors with a unit of measurement do not appear in the logbook. Read them with
\`hactl history\`. How far back the logbook reaches depends on the recorder
(purge_keep_days, 10 days by default). A window Home Assistant cannot answer
within 10 seconds fails timeout.

Recognizable secrets print as REDACTED, states of password helpers included.
Others may not.

  hactl logbook
  hactl logbook --entity light.kitchen --since 24h
  hactl logbook --device thermostat --limit 20
  hactl logbook --context 01JR8YV3X5K9F2M7N1QWERTYUI`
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
      await checkTargets(read, {
        ...(flags.entity !== undefined ? { entity: flags.entity } : {}),
        ...(flags.device !== undefined ? { device: flags.device } : {})
      });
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
