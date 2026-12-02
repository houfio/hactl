import { buildRouteMap } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { deleteCommand } from './delete.ts';
import { listCommand } from './list.ts';
import { setCommand } from './set.ts';
import { tokenSetCommand } from './token-set.ts';
import { useCommand } from './use.ts';
import { verifyCommand } from './verify.ts';

export const ctxRoutes = buildRouteMap<
  'list' | 'use' | 'set' | 'delete' | 'token-set' | 'verify',
  HactlContext
>({
  routes: {
    list: listCommand,
    use: useCommand,
    set: setCommand,
    delete: deleteCommand,
    'token-set': tokenSetCommand,
    verify: verifyCommand
  },
  docs: {
    brief: 'Manage contexts: the Home Assistant instances hactl can talk to',
    fullDescription: [
      'Manage contexts: the Home Assistant instances hactl can talk to.',
      '',
      'To select a context for one folder and everything below it, put {"context": "<name>"} in a .hactl.json there. The nearest one wins over the global selection.'
    ].join('\n')
  }
});
