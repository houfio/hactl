import { buildRouteMap } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { viewCommand } from './view.ts';

export const configRoutes = buildRouteMap<'view', HactlContext>({
  routes: { view: viewCommand },
  docs: {
    brief: 'Inspect layered settings (flags, HACTL_* variables, .hactl.json, global config.json)'
  }
});
