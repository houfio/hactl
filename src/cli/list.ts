import type { HactlContext } from './context.ts';
import { printJson } from './context.ts';
import {
  AdminRequiredError,
  HaCommandError,
  NotFoundError,
  UnauthorizedError,
  UsageError
} from './errors.ts';

export function printItems<T extends { readonly id: string }>(
  context: HactlContext,
  items: readonly T[],
  id: string | undefined,
  kind: string,
  summary: (item: T) => Partial<T>,
  { count, limit }: ListFlags
): void {
  if (count === true) {
    printJson(context, { count: items.length });
    return;
  }
  const list = limit === undefined ? items : items.slice(0, limit);
  const found = id === undefined ? list.map(summary) : findById(items, id, kind);
  printJson(context, found);
}

export function findById<T extends { readonly id: string }>(
  items: readonly T[],
  id: string,
  kind: string
): T {
  const item = items.find((candidate) => candidate.id === id);
  if (item === undefined) {
    throw new NotFoundError(`${kind} "${id}" does not exist`);
  }
  return item;
}

export function pick<T extends object, K extends keyof T>(item: T, keys: readonly K[]): Pick<T, K> {
  return Object.fromEntries(
    keys.filter((key) => key in item).map((key) => [key, item[key]])
  ) as Pick<T, K>;
}

export const idParameter = (brief: string) =>
  ({ brief, placeholder: 'id', parse: String, optional: true }) as const;

export const filterFlag = (brief: string, placeholder: string) =>
  ({ kind: 'parsed', parse: String, optional: true, brief, placeholder }) as const;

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

export interface ListFlags {
  readonly limit?: number;
  readonly count?: boolean;
}

/** Call before connecting. */
export function checkListFlags(flags: ListFlags, id: string | undefined): void {
  if (flags.limit !== undefined && flags.count === true) {
    throw new UsageError('--limit and --count cannot be combined');
  }
  if (id !== undefined && (flags.limit !== undefined || flags.count === true)) {
    throw new UsageError('--limit and --count apply to a list, not to an ID');
  }
}

/** Call before connecting: `--diagnostics` applies to one item, not to a list. */
export function checkDiagnosticsFlags(
  flags: ListFlags & { readonly diagnostics?: boolean },
  id: string | undefined,
  filters: readonly (string | undefined)[]
): void {
  if (flags.diagnostics !== true) {
    return;
  }
  if (id === undefined) {
    throw new UsageError('--diagnostics requires an ID');
  }
  if (
    flags.limit !== undefined ||
    flags.count === true ||
    filters.some((filter) => filter !== undefined)
  ) {
    throw new UsageError('--diagnostics cannot be combined with --limit, --count or filters');
  }
}

/** A sub-read HA refused or does not support: the section is omitted, not fatal. */
function refused(error: unknown): boolean {
  return (
    error instanceof UnauthorizedError ||
    error instanceof AdminRequiredError ||
    (error instanceof HaCommandError &&
      (error.haCode === 'not_found' || error.haCode === 'unknown_command'))
  );
}

export async function optionalRead<T>(
  names: Set<string>,
  name: string,
  read: () => Promise<T>
): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    if (!refused(error)) {
      throw error;
    }
    names.add(name);
    return undefined;
  }
}
