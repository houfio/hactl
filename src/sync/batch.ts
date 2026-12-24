import { ConflictError, NotFoundError } from '../core/errors.ts';

/** Checks every item before any is written, and names all that refuse instead of only the first. */
export async function checkAll<T, R>(items: readonly T[], check: (item: T) => Promise<R>) {
  const passed: R[] = [];
  const refused: (ConflictError | NotFoundError)[] = [];
  for (const item of items) {
    try {
      // eslint-disable-next-line no-await-in-loop -- A check can depend on what earlier items change.
      passed.push(await check(item));
    } catch (error) {
      if (!(error instanceof ConflictError || error instanceof NotFoundError)) throw error;
      refused.push(error);
    }
  }
  const [first, ...others] = refused;
  if (!first) return passed;
  if (!others.length) throw first;
  const Refusal = refused.some((error) => error instanceof ConflictError)
    ? ConflictError
    : NotFoundError;
  const hints = new Set(refused.flatMap(({ hint }) => hint ?? []));
  throw new Refusal(
    `${refused.length} of ${items.length} items refused, nothing was changed: ${refused.map((error) => error.message).join('; ')}`,
    [...hints].join(' ') || undefined
  );
}
