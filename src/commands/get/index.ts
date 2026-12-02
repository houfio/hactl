import { buildRouteMap } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { areasCommand } from './areas.ts';
import { devicesCommand } from './devices.ts';
import { entitiesCommand } from './entities.ts';
import { servicesCommand } from './services.ts';

export const getRoutes = buildRouteMap<'entities' | 'devices' | 'areas' | 'services', HactlContext>(
  {
    routes: {
      entities: entitiesCommand,
      devices: devicesCommand,
      areas: areasCommand,
      services: servicesCommand
    },
    docs: { brief: 'Read entities, devices, areas and services from Home Assistant' }
  }
);
