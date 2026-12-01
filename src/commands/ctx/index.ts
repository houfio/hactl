import { buildRouteMap } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { currentCommand } from './current.ts';
import { deleteCommand } from './delete.ts';
import { describeCommand } from './describe.ts';
import { listCommand } from './list.ts';
import { setCommand } from './set.ts';
import { tokenSetCommand } from './token-set.ts';
import { useCommand } from './use.ts';
import { verifyCommand } from './verify.ts';

export const ctxRoutes = buildRouteMap<
  'list' | 'use' | 'current' | 'describe' | 'set' | 'delete' | 'token-set' | 'verify',
  HactlContext
>({
  routes: {
    list: listCommand,
    use: useCommand,
    current: currentCommand,
    describe: describeCommand,
    set: setCommand,
    delete: deleteCommand,
    'token-set': tokenSetCommand,
    verify: verifyCommand
  },
  docs: { brief: 'Manage contexts: the Home Assistant instances hactl can talk to' }
});
