import type { TypedPositionalParameter } from '@stricli/core';
import { UsageError } from '../core/errors.ts';
import { parseContextName } from '../local/contexts.ts';
import type { HactlContext } from './context.ts';

export const positiveInteger = (flag: string) => (input: string) => {
  const value = Number(input);
  if (!/^\d+$/.test(input) || !Number.isSafeInteger(value) || value < 1) {
    throw new UsageError(`${flag} must be a whole number, 1 or more`);
  }
  return value;
};

export const targetFlag = (brief: string, placeholder = 'id') =>
  ({ kind: 'parsed', variadic: true, brief, parse: String, placeholder, optional: true }) as const;

const timeFlag = (brief: string) =>
  ({ kind: 'parsed', parse: String, optional: true, brief, placeholder: 'time' }) as const;

export const windowFlags = {
  since: timeFlag('Window start: duration, date or date-time (default one hour before the end)'),
  until: timeFlag('Window end: duration, date or date-time (default now)')
};

export const contextNameParameter: TypedPositionalParameter<string, HactlContext> = {
  brief: 'Context name',
  placeholder: 'name',
  parse: parseContextName
};
