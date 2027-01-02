import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UsageError } from '../../src/core/errors.ts';
import { parseWindow as windowOf } from '../../src/core/window.ts';

function parseWindow(...args: Parameters<typeof windowOf>) {
  const window = windowOf(...args);
  if (typeof window === 'function') throw new Error('Unexpected calendar lookup');
  return window;
}

const now = Temporal.Instant.from('2026-01-01T09:00:00.000Z');

test('a civil day starts at the first valid instant even when midnight was skipped', () => {
  const observation = Temporal.Instant.from('2018-11-05T02:00Z');
  const resolve = windowOf(observation, { since: 'yesterday', until: 'today' });
  assert.ok(typeof resolve === 'function');
  const calendar = resolve('America/Sao_Paulo');
  assert.equal(calendar.start.toString(), '2018-11-04T03:00:00Z');
  assert.equal(calendar.end.toString(), '2018-11-05T02:00:00Z');
  assert.equal(parseWindow(observation, { since: '1d' }).start.toString(), '2018-11-04T02:00:00Z');
});

test('durations end that far before now', () => {
  for (const [value, ms] of [
    ['30s', 30_000],
    ['30m', 1_800_000],
    ['2h', 7_200_000],
    ['7d', 604_800_000]
  ] as const) {
    assert.equal(
      parseWindow(now, { since: value }).start.epochMilliseconds,
      now.epochMilliseconds - ms
    );
  }
});

test('a date and time without an offset is local time', () => {
  const start = parseWindow(now, { since: '2025-12-31T08:30' }).start;
  assert.equal(
    start.toZonedDateTimeISO(Temporal.Now.timeZoneId()).toPlainDateTime().toString(),
    '2025-12-31T08:30:00'
  );
  const withSeconds = parseWindow(now, { since: '2025-12-31T08:30:15.250' }).start;
  assert.equal(
    withSeconds.toZonedDateTimeISO(Temporal.Now.timeZoneId()).toPlainDateTime().toString(),
    '2025-12-31T08:30:15.25'
  );
});

test('a date and time with Z or an offset keeps it', () => {
  for (const value of ['2025-12-31T08:30:00Z', '2025-12-31T10:30:00+02:00']) {
    const start = parseWindow(now, { since: value }).start;
    assert.equal(start.toString(), '2025-12-31T08:30:00Z', value);
  }
});

test('without flags the window is the last hour ending now', () => {
  const window = parseWindow(now, {});
  assert.equal(window.start.epochMilliseconds, now.epochMilliseconds - 3_600_000);
  assert.ok(window.end.equals(now));
});

test('--until defaults to now and may be in the future', () => {
  const window = parseWindow(now, { since: '2026-01-01T08:00:00Z', until: '2026-01-01T10:00:00Z' });
  assert.equal(window.start.toString(), '2026-01-01T08:00:00Z');
  assert.equal(window.end.toString(), '2026-01-01T10:00:00Z');
});

test('unreadable values fail with usage_error', () => {
  for (const value of [
    'tomorrow',
    '1w',
    '2.5h',
    'abc',
    '2026-02-31',
    '2026-02-31T08:00Z',
    '2026-02-31T08:00+02:00',
    '2026-13-01',
    '2026-01-01 08:00',
    '2026-01-01T25:00',
    '2026-01-01T08:60',
    '2026-01-01T08'
  ]) {
    assert.throws(() => parseWindow(now, { since: value }), UsageError, value);
  }
});

test('a start in the future fails with usage_error', () => {
  assert.throws(() => parseWindow(now, { since: '2027-01-01' }), UsageError);
  assert.throws(() => parseWindow(now, { since: '2026-01-01T10:00:00Z' }), UsageError);
});

test('a start not before the end fails with usage_error', () => {
  assert.throws(
    () =>
      parseWindow(now, {
        since: '2025-01-01T00:00:00.000001Z',
        until: '2025-01-01T00:00:00.000002Z'
      }),
    UsageError
  );
  assert.throws(() => parseWindow(now, { since: '1h', until: '2h' }), UsageError);
  assert.throws(() => parseWindow(now, { since: '30m', until: '30m' }), UsageError);
  assert.throws(
    () => parseWindow(now, { since: '2025-12-31T10:00:00Z', until: '2025-12-31T08:00:00Z' }),
    UsageError
  );
});

test('an empty window without --until says --since must be in the past', () => {
  assert.throws(() => parseWindow(now, { since: '0h' }), /--since must be in the past/);
  assert.throws(
    () => parseWindow(now, { since: '0h', until: '1h' }),
    /--since must be before --until/
  );
});

test('a lone --until gives the hour ending there', () => {
  const window = parseWindow(now, { until: '2h' });
  assert.equal(window.end.epochMilliseconds, now.epochMilliseconds - 7_200_000);
  assert.equal(window.start.epochMilliseconds, now.epochMilliseconds - 10_800_000);
});
