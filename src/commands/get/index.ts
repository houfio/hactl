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
    docs: {
      brief: 'Read entities, devices, areas and services from Home Assistant',
      fullDescription: `Read entities, devices, areas and services from Home Assistant

Reads from the active context over the WebSocket API; SSH is not needed.
Without an id a command prints an array sorted by "id". With an id it prints that one item
in full. Items refer to each other by id, so an "area" or "device" value can be passed to
another command.`
    }
  }
);
