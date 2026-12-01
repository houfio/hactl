import type { TypedFlagParameter, TypedPositionalParameter } from '@stricli/core';
import type { HactlContext } from '../context.ts';
import { parseContextName } from '../contexts.ts';

export const contextFlag: TypedFlagParameter<string | undefined, HactlContext> = {
  kind: 'parsed',
  parse: String,
  optional: true,
  placeholder: 'name',
  brief: 'Use this context for this command only'
};

export const contextNameParameter: TypedPositionalParameter<string, HactlContext> = {
  brief: 'Context name',
  placeholder: 'name',
  parse: parseContextName
};
