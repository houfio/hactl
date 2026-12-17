import { type } from 'arktype';
import { compact } from '../core/util.ts';
import { iso } from '../core/window.ts';
import type { ConnectionEnv } from '../ha/http.ts';
import { nullableText } from '../ha/schemas.ts';
import { readRecorder, type RecorderFlags } from './recorder.ts';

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

interface LogbookFlags extends RecorderFlags {
  readonly entity?: readonly string[];
  readonly device?: readonly string[];
  readonly eventContext?: string;
}

/** HA's context_* fields become "cause"; context_user_id is the causing user. */
function causeOf(entry: typeof logbookEntry.infer): Record<string, unknown> | undefined {
  const service =
    entry.context_service === undefined
      ? undefined
      : `${entry.context_domain ?? ''}.${entry.context_service}`;
  const state = entry.context_state ?? undefined;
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

function mapEntry(entry: typeof logbookEntry.infer): Record<string, unknown> {
  const entity = entry.entity_id;
  const state = entry.state ?? undefined;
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
    cause: causeOf(entry)
  });
}

export async function logbook(deps: ConnectionEnv & { now: () => Date }, flags: LogbookFlags) {
  const result = await readRecorder(deps, flags, logbookEvents, {
    command: 'logbook/get_events',
    timeoutHint:
      'Narrow the window with --since/--until or filter with --entity, --device or --event-context.',
    parameters: { context_id: flags.eventContext }
  });
  return result
    .map(mapEntry)
    .sort((a, b) => String(a['time']).localeCompare(String(b['time'])))
    .slice(flags.limit === undefined ? 0 : -flags.limit);
}
