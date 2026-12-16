import {
  AdminRequiredError,
  HaCommandError,
  NotFoundError,
  UnauthorizedError,
  UsageError
} from './errors.ts';

export function findById<T extends { readonly id?: string | undefined }>(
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

export const filterFlag = (brief: string, placeholder: string) =>
  ({ type: 'text', brief, placeholder }) as const;

export const searchFlag = (fields: string) =>
  filterFlag(`Match all words across ${fields}, ignoring case`, 'text');

export interface SearchFields {
  readonly id: string;
  readonly name?: string | undefined;
  readonly texts: readonly (string | undefined)[];
}

export function matchWords(query: string) {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) throw new UsageError('the query cannot be empty');
  const words = trimmed.split(/\s+/);
  return ({ id, name, texts }: SearchFields) => {
    const fields = [id, name, ...texts].map((value) => value?.toLowerCase());
    return words.every((word) => fields.some((field) => field?.includes(word)));
  };
}

export function filterSearch<T>(
  items: T[],
  query: string | undefined,
  project: (item: T) => SearchFields
) {
  if (query === undefined) return items;
  const matches = matchWords(query);
  return items.filter((item) => matches(project(item)));
}

export interface ListFlags {
  readonly limit?: number;
  readonly count?: boolean;
}

/** Call before connecting. */
export function checkListFlags(
  flags: ListFlags & { readonly search?: string },
  id: string | undefined
): void {
  if (flags.search !== undefined && !flags.search.trim())
    throw new UsageError('the query cannot be empty');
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
