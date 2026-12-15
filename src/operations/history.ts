import { type } from 'arktype';
import { TimeoutError } from '../core/errors.ts';
import { compact } from '../core/util.ts';
import { iso, parseWindow } from '../core/window.ts';
import { parseResult, withHa, type ConnectionEnv } from '../ha/http.ts';
import { checkTargets } from '../kinds/service.ts';

// history/history_during_period always answers with the compressed state keys.
const historyChange = type({
  s: 'string',
  lu: 'number',
  'a?': 'unknown',
  'lc?': 'number'
});

const historyResult = type({ '[string]': historyChange.array() });

export interface HistoryFlags {
  readonly since?: string;
  readonly until?: string;
  readonly allChanges?: boolean;
  readonly attributes?: boolean;
  readonly limit?: number;
}

export async function history(
  deps: ConnectionEnv & { now: () => Date },
  flags: HistoryFlags,
  entityIds: string[]
) {
  const window = parseWindow(deps.now(), flags);
  return withHa(deps, async ({ session, read }) => {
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
      parseResult(historyResult, result, 'history/history_during_period')
    ).map(([id, states]) => ({
      id,
      changes: states
        .map((change) =>
          compact({
            time: iso(change.lu),
            state: change.s,
            attributes: flags.attributes === true ? change.a : undefined
          })
        )
        .slice(flags.limit === undefined ? 0 : -flags.limit)
    }));
    return output;
  });
}
