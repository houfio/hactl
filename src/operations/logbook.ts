import { type } from 'arktype';
import { TimeoutError } from '../core/errors.ts';
import { compact } from '../core/util.ts';
import { iso, parseWindow } from '../core/window.ts';
import { parseResult, withHa, type ConnectionEnv } from '../ha/http.ts';
import { nullableText } from '../ha/schemas.ts';
import { checkTargets } from '../kinds/service.ts';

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

export interface LogbookFlags {
  readonly since?: string;
  readonly until?: string;
  readonly entity?: readonly string[];
  readonly device?: readonly string[];
  readonly context?: string;
  readonly limit?: number;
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
  const window = parseWindow(deps.now(), flags);
  return withHa(deps, async ({ session, read }) => {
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
    const output = parseResult(logbookEvents, result, 'logbook/get_events')
      .map((entry) => mapEntry(entry))
      .sort((a, b) => String(a['time']).localeCompare(String(b['time'])))
      .slice(flags.limit === undefined ? 0 : -flags.limit);
    return output;
  });
}
