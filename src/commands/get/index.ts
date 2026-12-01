import { buildRouteMap } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { areasCommand } from './areas.ts';
import { devicesCommand } from './devices.ts';
import { entitiesCommand } from './entities.ts';

export const getRoutes = buildRouteMap<'entities' | 'devices' | 'areas', HactlContext>({
  routes: { entities: entitiesCommand, devices: devicesCommand, areas: areasCommand },
  docs: { brief: 'Read entities, devices and areas from Home Assistant' }
});
