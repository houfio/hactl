import type { TypedPositionalParameter } from '@stricli/core';
import type { HactlContext } from '../context.ts';
import { parseContextName } from '../contexts.ts';

export const contextNameParameter: TypedPositionalParameter<string, HactlContext> = {
  brief: 'Context name',
  placeholder: 'name',
  parse: parseContextName
};
