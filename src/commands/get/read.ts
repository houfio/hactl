import { type } from 'arktype';
import { resolveActiveContext } from '../../active.ts';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import { HaError, NotFoundError } from '../../errors.ts';
import { openHa } from '../../ws.ts';

/** Sends `commands` over one WebSocket session to the active context and returns their results. */
export async function readHa(
  context: HactlContext,
  commands: readonly string[]
): Promise<unknown[]> {
  const { context: target, token } = await resolveActiveContext(context);
  const session = await openHa(context.connect, target, token);
  try {
    return await Promise.all(commands.map((command) => session.send(command)));
  } finally {
    session.close();
  }
}

export function parseResult<T>(
  schema: (data: unknown) => T | type.errors,
  data: unknown,
  command: string
): T {
  const result = schema(data);
  if (result instanceof type.errors) {
    throw new HaError(`${command} returned an unexpected result: ${result.summary}`);
  }
  return result;
}

/** Prints the item with `id`, or the summaries of all items when no id is given. */
export function printItems<T extends { readonly id: string }>(
  context: HactlContext,
  items: readonly T[],
  id: string | undefined,
  kind: string,
  summary: (item: T) => Partial<T>
): void {
  if (id === undefined) {
    printJson(context, items.map(summary));
    return;
  }
  printJson(context, findById(items, id, kind));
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
