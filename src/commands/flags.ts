import type { TypedFlagParameter } from '@stricli/core';
import type { HactlContext } from '../context.ts';

/** Shared `--context` flag for every command that resolves a context. Selects for one command only. */
export const contextFlag: TypedFlagParameter<string | undefined, HactlContext> = {
  kind: 'parsed',
  parse: String,
  optional: true,
  placeholder: 'name',
  brief: 'Use this context for this command only'
};
