import { type } from 'arktype';
import { resolveActiveContext, type ActiveContext } from '../../active.ts';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import {
  AdminRequiredError,
  HaCommandError,
  HaError,
  NotFoundError,
  UnauthorizedError,
  UsageError
} from '../../errors.ts';
import type { Schema } from '../../json-file.ts';
import { redactData, redactText } from '../../redact.ts';
import type { Secret } from '../../secret.ts';
import { openHa, type HaSession } from '../../ws.ts';

/** Runs `use` with one WebSocket session to the active context; `token` is for redaction. */
export async function withHa<T>(
  context: HactlContext,
  use: (session: HaSession, token: Secret) => Promise<T>,
  active?: ActiveContext
): Promise<{ readonly value: T; readonly token: Secret }> {
  const resolved = active ?? (await resolveActiveContext(context));
  const { token } = resolved;
  const session = await openHa(context.connect, resolved);
  try {
    return { value: await use(session, token), token };
  } finally {
    session.close();
  }
}

/** Sends `commands` over one session and returns their results. */
export const readHa = (
  context: HactlContext,
  commands: readonly string[],
  active?: ActiveContext
) =>
  withHa(
    context,
    (session) => Promise.all(commands.map((command) => session.send(command))),
    active
  );

export function parseResult<T>(
  schema: Schema<T>,
  data: unknown,
  command: string,
  token: Secret
): T {
  const result = schema(data);
  if (result instanceof type.errors) {
    throw new HaError(
      `${command} returned an unexpected result: ${redactText(result.summary, token)}`
    );
  }
  return result;
}

/** Prints one item by id, or the count or redacted summaries of a list. */
export function printItems<T extends { readonly id: string }>(
  context: HactlContext,
  items: readonly T[],
  id: string | undefined,
  kind: string,
  summary: (item: T) => Partial<T>,
  token: Secret,
  { count, limit }: ListFlags
): void {
  if (count === true) {
    printJson(context, { count: items.length });
    return;
  }
  const list = limit === undefined ? items : items.slice(0, limit);
  const found = id === undefined ? list.map(summary) : findById(items, id, kind);
  printJson(context, redactData(found, token));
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

/** A sub-read HA refused or does not support: the section is omitted, not fatal. */
function refused(error: unknown): boolean {
  return (
    error instanceof UnauthorizedError ||
    error instanceof AdminRequiredError ||
    (error instanceof HaCommandError &&
      (error.haCode === 'unauthorized' ||
        error.haCode === 'not_found' ||
        error.haCode === 'unknown_command'))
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
