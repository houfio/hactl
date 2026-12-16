import { type } from 'arktype';
import { compact } from '../core/util.ts';
import { iso } from '../core/window.ts';
import type { ConnectionEnv } from '../ha/http.ts';
import { readRecorder, type RecorderFlags } from './recorder.ts';

// history/history_during_period always answers with the compressed state keys.
const historyChange = type({
  s: 'string',
  lu: 'number',
  'a?': 'unknown',
  'lc?': 'number'
});

const historyResult = type({ '[string]': historyChange.array() });

interface HistoryFlags extends RecorderFlags {
  readonly allChanges?: boolean;
  readonly attributes?: boolean;
}

export async function history(
  deps: ConnectionEnv & { now: () => Date },
  flags: HistoryFlags,
  entityIds: string[]
) {
  const result = await readRecorder(deps, { ...flags, entity: entityIds }, historyResult, {
    command: 'history/history_during_period',
    timeoutHint: 'Narrow the window with --since/--until or pass fewer entity IDs.',
    parameters: {
      significant_changes_only: !flags.allChanges,
      minimal_response: flags.attributes !== true,
      no_attributes: flags.attributes !== true
    }
  });
  return Object.entries(result).map(([id, states]) => ({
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
}
