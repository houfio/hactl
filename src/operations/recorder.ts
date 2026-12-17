import { HaError, TimeoutError } from '../core/errors.ts';
import { compact, isObject } from '../core/util.ts';
import { parseWindow, utc } from '../core/window.ts';
import { type ConnectionEnv, parseResult, withHa } from '../ha/http.ts';
import type { HaSession } from '../ha/websocket.ts';
import { checkTargets } from '../kinds/service.ts';
import type { Schema } from '../local/json-file.ts';

export interface RecorderFlags {
  readonly since?: string;
  readonly until?: string;
  readonly limit?: number;
}

export async function resolveWindow(session: HaSession, window: ReturnType<typeof parseWindow>) {
  if (typeof window !== 'function') return window;
  const config = await session.send('get_config');
  if (!isObject(config) || typeof config['time_zone'] !== 'string')
    throw new HaError('Missing Home Assistant time_zone');
  return window(config['time_zone']);
}

export async function readRecorder<T>(
  deps: ConnectionEnv & { now: () => Temporal.Instant },
  flags: RecorderFlags & { entity?: readonly string[]; device?: readonly string[] },
  schema: Schema<T>,
  query: {
    command: string;
    parameters: Record<string, unknown>;
    timeoutHint: string;
  }
) {
  const window = parseWindow(deps.now(), flags);
  return withHa(deps, async ({ session, read }) => {
    const { start, end } = await resolveWindow(session, window);
    await checkTargets(read, flags);
    const parameters = compact({
      start_time: utc(start),
      end_time: utc(end),
      entity_ids: flags.entity,
      device_ids: flags.device,
      ...query.parameters
    });
    try {
      return parseResult(schema, await session.send(query.command, parameters), query.command);
    } catch (error) {
      if (error instanceof TimeoutError) throw new TimeoutError(error.message, query.timeoutHint);
      throw error;
    }
  });
}
