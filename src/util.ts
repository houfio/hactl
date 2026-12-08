import { createHash } from 'node:crypto';

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const sha256 = (data: string | Uint8Array): string =>
  createHash('sha256').update(data).digest('hex');

export const errorMessage = (exc: unknown): string =>
  exc instanceof Error ? exc.message : String(exc);

export const jsonText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
