import { TimeoutError } from '../core/errors.ts';
import { compact } from '../core/util.ts';
import { parseWindow } from '../core/window.ts';
import { type ConnectionEnv, parseResult, withHa } from '../ha/http.ts';
import { checkTargets } from '../kinds/service.ts';
import type { Schema } from '../local/json-file.ts';

export interface RecorderFlags {
  readonly since?: string;
  readonly until?: string;
  readonly limit?: number;
}

export async function readRecorder<T>(
  deps: ConnectionEnv & { now: () => Date },
  flags: RecorderFlags & { entity?: readonly string[]; device?: readonly string[] },
  schema: Schema<T>,
  query: {
    command: string;
    parameters: Record<string, unknown>;
    timeoutHint: string;
  }
) {
  const { start, end } = parseWindow(deps.now(), flags);
  return withHa(deps, async ({ session, read }) => {
    await checkTargets(read, flags);
    const parameters = compact({
      start_time: start.toISOString(),
      end_time: end.toISOString(),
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
