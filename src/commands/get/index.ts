import { buildRouteMap } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { areasCommand } from './areas.ts';
import { devicesCommand } from './devices.ts';
import { entitiesCommand } from './entities.ts';
import { floorsCommand } from './floors.ts';
import { labelsCommand } from './labels.ts';
import { servicesCommand } from './services.ts';

type Resource = 'entities' | 'devices' | 'areas' | 'floors' | 'labels' | 'services';

export const getRoutes = buildRouteMap<Resource, HactlContext>({
  routes: {
    entities: entitiesCommand,
    devices: devicesCommand,
    areas: areasCommand,
    floors: floorsCommand,
    labels: labelsCommand,
    services: servicesCommand
  },
  docs: {
    brief: 'Read entities, devices, areas, floors, labels and services from Home Assistant',
    fullDescription: `Read entities, devices, areas, floors, labels and services from Home Assistant

Reads from the active context over the WebSocket API; SSH is not needed.
Without an id, a command prints a JSON array of summaries sorted by "id". With an id, it
prints one JSON object with more detail, or fails with not_found if no item matches.
Items refer to each other by id, so an "area", "device", "floor" or an entry in "labels"
can be passed to another command. Zones are entities: \`hactl get entities --domain zone\`.`
  }
});
