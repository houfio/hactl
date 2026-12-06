import { isDeepStrictEqual } from 'node:util';

export type Attributes = Readonly<Record<string, unknown>>;

/** Attributes that differ; one that was removed is `null`. */
export function changedAttributes(before: Attributes, after: Attributes): Attributes {
  return Object.fromEntries(
    [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .filter((key) => !isDeepStrictEqual(before[key], after[key]))
      .map((key) => [key, after[key] ?? null])
  );
}
