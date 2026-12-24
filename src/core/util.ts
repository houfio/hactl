import { createHash } from 'node:crypto';

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The string members of a scalar-or-array field. */
export const strings = (value: unknown): string[] =>
  [value].flat().filter((item): item is string => typeof item === 'string');

/** The value when it is a non-empty string. */
export const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

export const sha256 = (data: string | Uint8Array): string =>
  createHash('sha256').update(data).digest('hex');

export const errorMessage = (exc: unknown): string =>
  exc instanceof Error ? exc.message : String(exc);

export const jsonText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** `T` with every field that may be `undefined` made optional instead. */
type Compact<T> = {
  [K in keyof T as undefined extends T[K] ? never : K]: T[K];
} & { [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<T[K], undefined> };

/** Drops `undefined` and `null` fields, so absent values never reach the output. */
export function compact<T extends object>(value: T): Compact<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, field]) => field !== undefined && field !== null)
  ) as Compact<T>;
}

const joinItems = (items: readonly string[], conjunction: string): string =>
  items.length <= 1
    ? (items[0] ?? '')
    : `${items.slice(0, -1).join(', ')} ${conjunction} ${items[items.length - 1]}`;

/** `['a','b','c']` → `a, b or c`. */
export const joinOr = (items: readonly string[]): string => joinItems(items, 'or');

/** `['a','b','c']` → `a, b and c`. */
export const joinAnd = (items: readonly string[]): string => joinItems(items, 'and');

/** Greedy word wrap at `width` columns, for generated help paragraphs. */
export function wrapText(paragraph: string, width = 78): string {
  const lines: string[] = [];
  let line = '';
  for (const word of paragraph.split(' ')) {
    if (line === '') {
      line = word;
    } else if (line.length + 1 + word.length <= width) {
      line += ` ${word}`;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line !== '') {
    lines.push(line);
  }
  return lines.join('\n');
}

export const byId = <T extends { readonly id: string }>(a: T, b: T) => a.id.localeCompare(b.id);
export const flag = (value: string | null | undefined): true | undefined =>
  value === undefined || value === null ? undefined : true;

/** `task` on each item, at most `limit` in flight. */
export const mapWithLimit = <T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<R>
): Promise<R[]> => Promise.all(startWithLimit(items, limit, task));

/** Starts at most `limit` tasks at once and gives each item's own promise, in item order. */
export function startWithLimit<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<R>
): Promise<R>[] {
  const slots = items.map(() => Promise.withResolvers<R>());
  let next = 0;
  const worker = async () => {
    for (let index = next++; index < items.length; index = next++) {
      const { resolve, reject } = slots[index]!;
      // eslint-disable-next-line no-await-in-loop -- Sequential within a worker; the cap comes from worker count.
      await task(items[index]!).then(resolve, reject);
    }
  };
  for (let index = 0; index < Math.min(limit, items.length); index++) void worker();
  return slots.map(({ promise }) => promise);
}
