import { UsageError } from '../core/errors.ts';
function parseLimit(input: string): number {
  const limit = Number(input);
  if (!/^\d+$/.test(input) || !Number.isSafeInteger(limit) || limit < 1) {
    throw new UsageError('--limit must be a whole number, 1 or more');
  }
  return limit;
}

export const listFlags = {
  limit: {
    kind: 'parsed',
    parse: parseLimit,
    optional: true,
    brief: 'Print at most this many items (positive whole number)',
    placeholder: 'items'
  },
  count: { kind: 'boolean', optional: true, brief: 'Print {"count": n} instead of the items' }
} as const;
