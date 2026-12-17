import { isDeepStrictEqual } from 'node:util';
import { type } from 'arktype';
import { HaError, NotFoundError, UsageError } from '../core/errors.ts';
import { compact } from '../core/util.ts';
import { iso, parseWindow, utc, type TimeWindow } from '../core/window.ts';
import { withHa, type ConnectionEnv } from '../ha/http.ts';
import { readStatistics } from '../ha/statistics.ts';
import { statistics } from '../kinds/statistic.ts';
import { readRecorder, resolveWindow, type RecorderFlags } from './recorder.ts';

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

function instant(ms: number) {
  try {
    return Temporal.Instant.fromEpochMilliseconds(ms);
  } catch {
    throw new HaError('Recorder returned an invalid statistics timestamp');
  }
}

type Row = typeof bucket.infer;
type Values = Record<string, number | string>;
function values(row: Row, wanted: ReadonlySet<string>) {
  const result: Values = {};
  for (const key of fields) {
    const value = row[key];
    if (wanted.has(key) && value != null) result[key] = value;
  }
  if (wanted.has('lastReset') && row.last_reset != null)
    result['lastReset'] = utc(instant(row.last_reset));
  return result;
}

const compare = Temporal.Instant.compare;
const floorHour = (t: Temporal.Instant) => t.round({ smallestUnit: 'hour', roundingMode: 'floor' });
function summarizeHours(
  rows: Row[],
  wanted: ReadonlySet<string>,
  tracked: readonly string[],
  { start, end }: TimeWindow,
  now: Temporal.Instant
) {
  const firstHour = start.round({ smallestUnit: 'hour', roundingMode: 'ceil' });
  const open = floorHour(now);
  const future = open.add({ hours: 1 });
  const stop = compare(end, open) < 0 ? floorHour(end) : open;
  const expected = Math.max(0, firstHour.until(stop).total('hour'));
  const excluded: { start: string; end: string; reason: string }[] = [];
  function exclude(from: Temporal.Instant, to: Temporal.Instant, reason: string) {
    const left = compare(from, start) < 0 ? start : from;
    const right = compare(to, end) > 0 ? end : to;
    if (compare(left, right) < 0) excluded.push({ start: utc(left), end: utc(right), reason });
  }
  if (compare(start, open) < 0) exclude(start, firstHour, 'partial');
  if (compare(end, open) < 0 && compare(stop, firstHour) >= 0) exclude(stop, end, 'partial');
  exclude(open, future, 'open');
  exclude(future, end, 'future');

  const gaps: { start: string; end: string }[] = [];
  const missingMetrics: Record<string, number> = {};
  let cursor = firstHour,
    recorded = 0;
  let first: string | undefined, last: string | undefined, latest: Values | undefined;
  function gap(to: Temporal.Instant) {
    if (compare(cursor, to) < 0) gaps.push({ start: utc(cursor), end: utc(to) });
  }
  for (const row of rows) {
    const at = instant(row.start),
      until = instant(row.end);
    if (!floorHour(at).equals(at) || !at.add({ hours: 1 }).equals(until))
      throw new HaError('Recorder returned an invalid hourly interval');
    if (compare(at, start) < 0 || compare(at, end) >= 0) continue;
    const time = utc(at),
      sample = values(row, wanted);
    if (time === last) {
      if (!isDeepStrictEqual(sample, latest))
        throw new HaError(`Conflicting Recorder buckets at ${time}`);
      continue;
    }
    first ??= time;
    last = time;
    latest = sample;
    if (compare(at, stop) >= 0) continue;
    gap(at);
    cursor = until;
    recorded++;
    for (const key of tracked)
      if (!Object.hasOwn(sample, key)) missingMetrics[key] = (missingMetrics[key] ?? 0) + 1;
  }
  gap(stop);
  return compact({
    start: utc(start),
    end: utc(end),
    first,
    last,
    latest,
    expected,
    recorded,
    missing: expected - recorded,
    gaps,
    excluded,
    missingMetrics
  });
}

type HistoryEnv = ConnectionEnv & { now: () => Temporal.Instant };

async function periodHistory(
  deps: HistoryEnv,
  flags: HistoryFlags,
  ids: string[],
  period: string,
  selected: readonly string[]
) {
  const now = deps.now();
  const window =
    flags.summary && flags.since === undefined && flags.until === undefined
      ? parseWindow(floorHour(now), { since: '24h' })
      : parseWindow(now, flags);
  const wanted = new Set(selected);
  const types = metrics
    .filter((key) => wanted.has(key))
    .map((key) => (key === 'lastReset' ? 'last_reset' : key));
  if (types.length !== wanted.size)
    throw new UsageError(`--metric must be one of ${metrics.join(', ')}`);
  const unique = [...new Set(ids)];
  return withHa(deps, async ({ session }) => {
    const { start, end } = await resolveWindow(session, window);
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
        start_time: utc(start),
        end_time: utc(end),
        statistic_ids: unique,
        period,
        types
      },
      buckets
    );
    return unique.map((id) => {
      const rows = (result[id] ?? []).sort((a, b) => a.start - b.start);
      const meta = metadata.get(id);
      const series = compact({ id, unit: meta?.unit });
      if (flags.summary) {
        // A reset timestamp is event metadata, not a reading expected every hour.
        const tracked = flags.metric
          ? [...wanted]
          : [
              ...(meta?.mean !== 'none' ? ['mean', 'min', 'max'] : []),
              ...(meta?.sum ? ['state', 'sum', 'change'] : [])
            ];
        return Object.assign(
          series,
          compact({ storedUnit: meta?.storedUnit }),
          summarizeHours(rows, wanted, tracked, { start, end }, now)
        );
      }
      return Object.assign(series, {
        statistics: rows.slice(flags.limit === undefined ? 0 : -flags.limit).map((row) =>
          Object.assign(
            {
              start: utc(instant(row.start)),
              end: utc(instant(row.end))
            },
            values(row, wanted)
          )
        )
      });
    });
  });
}

interface HistoryFlags extends RecorderFlags {
  readonly summary?: boolean;
  readonly period?: string;
  readonly metric?: readonly string[];
  readonly allChanges?: boolean;
  readonly attributes?: boolean;
}

export async function history(deps: HistoryEnv, flags: HistoryFlags, entityIds: string[]) {
  if (flags.summary && (flags.period !== undefined || flags.limit !== undefined))
    throw new UsageError('Use --summary alone for hourly coverage, without --period or --limit');
  const period = flags.summary ? 'hour' : flags.period;
  if (period !== undefined) {
    if (flags.attributes || flags.allChanges)
      throw new UsageError(
        '--attributes and --all-changes require raw history, without --period or --summary'
      );
    return periodHistory(deps, flags, entityIds, period, flags.metric ?? metrics);
  }
  if (flags.metric) throw new UsageError('--metric requires --period or --summary');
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
