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
