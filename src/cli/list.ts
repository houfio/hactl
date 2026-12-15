import { positiveInteger } from './flags.ts';

export const listFlags = {
  limit: {
    kind: 'parsed',
    parse: positiveInteger('--limit'),
    optional: true,
    brief: 'Print at most this many items (positive whole number)',
    placeholder: 'items'
  },
  count: { kind: 'boolean', optional: true, brief: 'Print {"count": n} instead of the items' }
} as const;
