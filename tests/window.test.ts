import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UsageError } from '../src/errors.ts';
import { parseDuration, parseWindow, startDurationTimer } from '../src/window.ts';

const now = new Date('2026-01-01T09:00:00.000Z');

test('durations end that far before now', () => {
  for (const [value, ms] of [
    ['30s', 30_000],
    ['30m', 1_800_000],
    ['2h', 7_200_000],
    ['7d', 604_800_000]
  ] as const) {
    assert.deepEqual(parseWindow(now, { since: value }).start, new Date(now.getTime() - ms));
  }
});

test('a date is its local midnight', () => {
  const start = parseWindow(now, { since: '2025-12-31' }).start;
  assert.deepEqual(start, new Date(2025, 11, 31));
  assert.deepEqual([start.getHours(), start.getMinutes(), start.getSeconds()], [0, 0, 0]);
});

test('a date and time without an offset is local time', () => {
  const start = parseWindow(now, { since: '2025-12-31T08:30' }).start;
  assert.deepEqual(start, new Date(2025, 11, 31, 8, 30, 0, 0));
  const withSeconds = parseWindow(now, { since: '2025-12-31T08:30:15.250' }).start;
  assert.deepEqual(withSeconds, new Date(2025, 11, 31, 8, 30, 15, 250));
});

test('a date and time with Z or an offset keeps it', () => {
  for (const value of ['2025-12-31T08:30:00Z', '2025-12-31T10:30:00+02:00']) {
    const start = parseWindow(now, { since: value }).start;
    assert.deepEqual(start, new Date('2025-12-31T08:30:00.000Z'), value);
  }
});

test('without flags the window is the last hour ending now', () => {
  const window = parseWindow(now, {});
  assert.deepEqual(window.start, new Date(now.getTime() - 3_600_000));
  assert.deepEqual(window.end, now);
});

test('--until defaults to now and may be in the future', () => {
  const window = parseWindow(now, { since: '2026-01-01T08:00:00Z', until: '2026-01-01T10:00:00Z' });
  assert.deepEqual(window.start, new Date('2026-01-01T08:00:00.000Z'));
  assert.deepEqual(window.end, new Date('2026-01-01T10:00:00.000Z'));
});

test('unreadable values fail with usage_error', () => {
  for (const value of [
    'yesterday',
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

test('long watch durations fire only after the final timer chunk', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const duration = parseDuration('--timeout', '25d');
  assert.equal(duration, 2_160_000_000n);
  let completed = 0;
  startDurationTimer(duration, () => {
    completed += 1;
  });
  t.mock.timers.tick(2_147_483_647);
  assert.equal(completed, 0);
  t.mock.timers.tick(12_516_352);
  assert.equal(completed, 0);
  t.mock.timers.tick(1);
  assert.equal(completed, 1);

  const cancel = startDurationTimer(duration, () => {
    completed += 1;
  });
  t.mock.timers.tick(2_147_483_647);
  cancel();
  t.mock.timers.tick(12_516_353);
  assert.equal(completed, 1);
});

test('a start in the future fails with usage_error', () => {
  assert.throws(() => parseWindow(now, { since: '2027-01-01' }), UsageError);
  assert.throws(() => parseWindow(now, { since: '2026-01-01T10:00:00Z' }), UsageError);
});

test('a start not before the end fails with usage_error', () => {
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
  assert.deepEqual(window.end, new Date(now.getTime() - 7_200_000));
  assert.deepEqual(window.start, new Date(now.getTime() - 10_800_000));
});

test('a past start with a future end is accepted', () => {
  const window = parseWindow(now, { since: '2h', until: '2026-01-02T00:00:00Z' });
  assert.deepEqual(window.start, new Date(now.getTime() - 7_200_000));
  assert.deepEqual(window.end, new Date('2026-01-02T00:00:00.000Z'));
});
