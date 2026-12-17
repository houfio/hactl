import { HaError, UsageError } from '../core/errors.ts';

export interface TimeWindow {
  readonly start: Temporal.Instant;
  readonly end: Temporal.Instant;
}

const durationPattern = /^(\d+)([smhd])$/;
// A day in a relative CLI duration is elapsed time, never a calendar adjustment.
function elapsed(unit: string, n: number) {
  switch (unit) {
    case 'd':
      return Temporal.Duration.from({ hours: n * 24 });
    case 'h':
      return Temporal.Duration.from({ hours: n });
    case 'm':
      return Temporal.Duration.from({ minutes: n });
    case 's':
      return Temporal.Duration.from({ seconds: n });
    default:
      throw new RangeError('Invalid duration unit');
  }
}
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const stampPattern =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::[0-5]\d(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})?$/;

const invalid = (flag: string, input: string) =>
  new UsageError(
    `${flag} "${input}" is not a duration such as 30m, a date such as 2026-01-01, or a date and time such as 2026-01-01T08:00`
  );

/** A duration ends that far before `now`; dates and offset-less times are this machine's local time. */
function parseWhen(flag: string, input: string, now: Temporal.Instant): Temporal.Instant {
  try {
    const span = durationPattern.exec(input);
    if (span?.[2]) return now.subtract(elapsed(span[2], Number(span[1])));
    const stamp = stampPattern.exec(input);
    if (stamp?.[1]) return Temporal.Instant.from(input);
    if (dayPattern.test(input)) {
      const date = Temporal.PlainDate.from(input);
      const start = date.toZonedDateTime(Temporal.Now.timeZoneId());
      if (start.toPlainDate().equals(date)) return start.toInstant();
    }
    if (stamp) {
      const local = Temporal.PlainDateTime.from(input);
      const zoned = local.toZonedDateTime(Temporal.Now.timeZoneId());
      // Reject skipped local times but retain the earlier instant on a repeated hour.
      if (zoned.toPlainDateTime().equals(local)) return zoned.toInstant();
    }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  throw invalid(flag, input);
}

export const utc = (instant: Temporal.Instant) => instant.toString({ fractionalSecondDigits: 3 });
export const iso = (epoch: number) =>
  utc(Temporal.Instant.fromEpochMilliseconds(Math.trunc(epoch * 1000)));

export const windowHelp = `today and yesterday mean the start of that calendar day in HA's configured
timezone. Use --since yesterday --until today for the previous HA day (possibly
23 or 25 hours); 1d always means 24 elapsed hours. Missing zone data fails ha_error.
--since and --until bound the window. Each accepts a duration that far before
now (a whole number with s, m, h or d, such as 30m or 7d), a date like
2026-01-01 (its local midnight), or a date and time like 2026-01-01T08:00,
local time unless it carries Z or an offset. Bounds round down to milliseconds
before validation and lookup. With one bound, --until defaults to now and
--since defaults to one hour before the chosen end. The end may be in the future. An unreadable
value, a future start or a start not before the end fails usage_error.`;

/** A positive `<n>s|m|h|d` duration in milliseconds; `0` and other shapes fail. */
export function parseDuration(flag: string, input: string): bigint {
  const span = durationPattern.exec(input);
  // Timers allow arbitrary-sized counts and are chunked at the Node timer boundary.
  const ms =
    span?.[1] && span[2] ? BigInt(span[1]) * BigInt(elapsed(span[2], 1).total('milliseconds')) : 0n;
  if (ms === 0n) {
    throw new UsageError(`${flag} "${input}" is not a duration such as 30s, 5m or 1h`);
  }
  return ms;
}

export function startDurationTimer(ms: bigint, complete: () => void): () => void {
  const maxDelay = 2_147_483_647n;
  let timer: ReturnType<typeof setTimeout>;
  const schedule = (remaining: bigint) => {
    const delay = remaining > maxDelay ? maxDelay : remaining;
    timer = setTimeout(
      () => (remaining > delay ? schedule(remaining - delay) : complete()),
      Number(delay)
    );
  };
  schedule(ms);
  return () => clearTimeout(timer);
}

type Bound = Temporal.Instant | 'today' | 'yesterday';
const milliseconds = (instant: Temporal.Instant) =>
  instant.round({ smallestUnit: 'millisecond', roundingMode: 'floor' });
function bound(flag: string, input: string, now: Temporal.Instant): Bound {
  return input === 'today' || input === 'yesterday'
    ? input
    : milliseconds(parseWhen(flag, input, now));
}

export function parseWindow(
  observation: Temporal.Instant,
  { since, until }: { readonly since?: string; readonly until?: string }
): TimeWindow | ((zone: string) => TimeWindow) {
  const now = milliseconds(observation);
  const end = until === undefined ? now : bound('--until', until, now);
  const start = since === undefined ? undefined : bound('--since', since, now);
  if (typeof start !== 'string' && typeof end !== 'string')
    return checkedWindow(now, start, end, until);
  if (start instanceof Temporal.Instant && Temporal.Instant.compare(start, now) > 0)
    throw new UsageError('--since is in the future');
  if (typeof start === 'string' && typeof end === 'string' && (start === end || start === 'today'))
    throw new UsageError('--since must be before --until');
  return (zone) => {
    let today: Temporal.ZonedDateTime;
    try {
      today = now.toZonedDateTimeISO(zone);
    } catch {
      throw new HaError('Invalid Home Assistant time_zone');
    }
    function resolve(value: Bound) {
      if (typeof value !== 'string') return value;
      const day = value === 'today' ? today : today.subtract({ days: 1 });
      return day.startOfDay().toInstant();
    }
    return checkedWindow(now, start && resolve(start), resolve(end), until);
  };
}

function checkedWindow(
  now: Temporal.Instant,
  from: Temporal.Instant | undefined,
  end: Temporal.Instant,
  until: string | undefined
) {
  const start = from ?? end.subtract({ hours: 1 });
  if (Temporal.Instant.compare(start, now) > 0) {
    throw new UsageError('--since is in the future');
  }
  if (Temporal.Instant.compare(start, end) >= 0) {
    throw new UsageError(
      until === undefined ? '--since must be in the past' : '--since must be before --until'
    );
  }
  return { start, end };
}
