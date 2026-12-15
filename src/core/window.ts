import { UsageError } from '../core/errors.ts';

interface TimeWindow {
  readonly start: Date;
  readonly end: Date;
}

const defaultMs = 3_600_000;
const durationPattern = /^(\d+)([smhd])$/;
const durations: Readonly<Record<string, number>> = {
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000
};
const dayPattern = /^(\d{4})-(\d{2})-(\d{2})$/;
const stampPattern =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})?$/;

const invalid = (flag: string, input: string) =>
  new UsageError(
    `${flag} "${input}" is not a duration such as 30m, a date such as 2026-01-01, or a date and time such as 2026-01-01T08:00`
  );

/** A duration ends that far before `now`; dates and offset-less times are this machine's local time. */
function parseWhen(flag: string, input: string, now: Date): Date {
  const span = durationPattern.exec(input);
  if (span !== null) {
    const date = new Date(now.getTime() - Number(span[1]) * (durations[span[2] as string] ?? 0));
    if (Number.isNaN(date.getTime())) {
      throw invalid(flag, input);
    }
    return date;
  }
  const day = dayPattern.exec(input);
  if (day !== null) {
    const [year, month, date] = [Number(day[1]), Number(day[2]), Number(day[3])];
    const local = new Date(year, month - 1, date);
    if (
      local.getFullYear() !== year ||
      local.getMonth() !== month - 1 ||
      local.getDate() !== date
    ) {
      throw invalid(flag, input);
    }
    return local;
  }
  const stamp = stampPattern.exec(input);
  if (stamp !== null) {
    if (stamp[8] !== undefined) {
      const dateText = input.slice(0, 10);
      const midnight = new Date(`${dateText}T00:00:00Z`);
      const parsed = new Date(input);
      if (
        Number.isNaN(parsed.getTime()) ||
        Number.isNaN(midnight.getTime()) ||
        !midnight.toISOString().startsWith(dateText) ||
        Number(stamp[4]) > 23
      ) {
        throw invalid(flag, input);
      }
      return parsed;
    }
    const [year, month, date, hour, minute, second] = [
      Number(stamp[1]),
      Number(stamp[2]),
      Number(stamp[3]),
      Number(stamp[4]),
      Number(stamp[5]),
      Number(stamp[6] ?? '0')
    ];
    const millis = Number((stamp[7]?.slice(1) ?? '').padEnd(3, '0').slice(0, 3) || '0');
    // Built from parts, not parsed: a date without an offset is local time, so
    // an overflow (February 31, 25:00) must be rejected rather than normalized.
    const local = new Date(year, month - 1, date, hour, minute, second, millis);
    if (
      local.getFullYear() !== year ||
      local.getMonth() !== month - 1 ||
      local.getDate() !== date ||
      local.getHours() !== hour ||
      local.getMinutes() !== minute ||
      local.getSeconds() !== second
    ) {
      throw invalid(flag, input);
    }
    return local;
  }
  throw invalid(flag, input);
}

export const iso = (epoch: number) => new Date(epoch * 1000).toISOString();

export const windowHelp = `--since and --until bound the window. Each accepts a duration that far before
now (a whole number with s, m, h or d, such as 30m or 7d), a date like
2026-01-01 (its local midnight), or a date and time like 2026-01-01T08:00,
local time unless it carries Z or an offset. The end defaults to now and may be
in the future. Omit --since to start one hour before the chosen end. An unreadable
value, a future start or a start not before the end fails usage_error.`;

/** A positive `<n>s|m|h|d` duration in milliseconds; `0` and other shapes fail. */
export function parseDuration(flag: string, input: string): bigint {
  const span = durationPattern.exec(input);
  const ms = span === null ? 0n : BigInt(span[1] ?? 0) * BigInt(durations[span[2] ?? ''] ?? 0);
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

/**
 * The `--since`/`--until` window, both UTC instants: default one hour ending `now`.
 * A future start or an empty or reversed window fails before any connection is opened.
 */
export function parseWindow(
  now: Date,
  { since, until }: { readonly since?: string; readonly until?: string }
): TimeWindow {
  const end = until === undefined ? now : parseWhen('--until', until, now);
  const start =
    since === undefined ? new Date(end.getTime() - defaultMs) : parseWhen('--since', since, now);
  if (start.getTime() > now.getTime()) {
    throw new UsageError('--since is in the future');
  }
  if (start.getTime() >= end.getTime()) {
    throw new UsageError(
      until === undefined ? '--since must be in the past' : '--since must be before --until'
    );
  }
  return { start, end };
}
