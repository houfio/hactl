import type { TypedPositionalParameter } from '@stricli/core';
import { parseContextName } from '../local/contexts.ts';
import type { HactlContext } from './context.ts';

export const contextNameParameter: TypedPositionalParameter<string, HactlContext> = {
  brief: 'Context name',
  placeholder: 'name',
  parse: parseContextName
};
