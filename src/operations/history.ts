import { type } from 'arktype';
import { HaError, NotFoundError, UsageError } from '../core/errors.ts';
import { compact } from '../core/util.ts';
import { iso, parseWindow } from '../core/window.ts';
import { withHa, type ConnectionEnv } from '../ha/http.ts';
import { readStatistics } from '../ha/statistics.ts';
import { statistics } from '../kinds/statistic.ts';
import { readRecorder, type RecorderFlags } from './recorder.ts';

// history/history_during_period always answers with the compressed state keys.
const historyChange = type({
  s: 'string',
  lu: 'number',
  'a?': 'unknown',
  'lc?': 'number'
});

const historyResult = type({ '[string]': historyChange.array() });

const fields = ['mean', 'min', 'max', 'sum', 'state', 'change'] as const;
export const metrics = [...fields, 'lastReset'] as const;
const optionalNumber = 'number | null';
const bucket = type({
  start: 'number',
  end: 'number',
  'mean?': optionalNumber,
  'min?': optionalNumber,
  'max?': optionalNumber,
  'sum?': optionalNumber,
  'state?': optionalNumber,
  'change?': optionalNumber,
  'last_reset?': optionalNumber
});
const buckets = type({ '[string]': bucket.array() });

function timestamp(ms: number) {
  const value = new Date(ms).toJSON();
  if (!value) throw new HaError('Recorder returned an invalid statistics timestamp');
  return value;
}

type HistoryEnv = ConnectionEnv & { now: () => Date };

async function periodHistory(
  deps: HistoryEnv,
  flags: RecorderFlags,
  ids: string[],
  period: string,
  selected: readonly string[]
) {
  const { start, end } = parseWindow(deps.now(), flags);
  const wanted = new Set(selected);
  const types = metrics
    .filter((key) => wanted.has(key))
    .map((key) => (key === 'lastReset' ? 'last_reset' : key));
  if (types.length !== wanted.size)
    throw new UsageError(`--metric must be one of ${metrics.join(', ')}`);
  const unique = [...new Set(ids)];
  return withHa(deps, async ({ session }) => {
    const metadata = new Map((await statistics(session, unique)).map((item) => [item.id, item]));
    for (const id of unique) {
      if (!metadata.has(id))
        throw new NotFoundError(
          `statistic "${id}" does not exist`,
          'Find IDs with `hactl get statistic`.'
        );
    }
    const result = await readStatistics(
      session,
      'recorder/statistics_during_period',
      {
        start_time: start.toISOString(),
        end_time: end.toISOString(),
        statistic_ids: unique,
        period,
        types
      },
      buckets
    );
    return unique.map((id) =>
      compact({
        id,
        unit: metadata.get(id)?.unit,
        statistics: (result[id] ?? [])
          .sort((a, b) => a.start - b.start)
          .slice(flags.limit === undefined ? 0 : -flags.limit)
          .map((row) => {
            const values: Record<string, number | string> = {
              start: timestamp(row.start),
              end: timestamp(row.end)
            };
            for (const key of fields) {
              const value = row[key];
              if (wanted.has(key) && value != null) values[key] = value;
            }
            if (wanted.has('lastReset') && row.last_reset != null)
              values['lastReset'] = timestamp(row.last_reset);
            return values;
          })
      })
    );
  });
}

interface HistoryFlags extends RecorderFlags {
  readonly period?: string;
  readonly metric?: readonly string[];
  readonly allChanges?: boolean;
  readonly attributes?: boolean;
}

export async function history(deps: HistoryEnv, flags: HistoryFlags, entityIds: string[]) {
  if (flags.period !== undefined) {
    if (flags.attributes || flags.allChanges)
      throw new UsageError('--attributes and --all-changes cannot be combined with --period');
    return periodHistory(deps, flags, entityIds, flags.period, flags.metric ?? metrics);
  }
  if (flags.metric) throw new UsageError('--metric requires --period');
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
