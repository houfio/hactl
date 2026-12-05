import { buildRouteMap } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { areasCommand } from './areas.ts';
import { devicesCommand } from './devices.ts';
import { entitiesCommand } from './entities.ts';
import { floorsCommand } from './floors.ts';
import { integrationsCommand } from './integrations.ts';
import { labelsCommand } from './labels.ts';
import { repairsCommand } from './repairs.ts';
import { servicesCommand } from './services.ts';

type Resource =
  | 'entities'
  | 'devices'
  | 'areas'
  | 'floors'
  | 'labels'
  | 'services'
  | 'integrations'
  | 'repairs';

export const getRoutes = buildRouteMap<Resource, HactlContext>({
  routes: {
    entities: entitiesCommand,
    devices: devicesCommand,
    areas: areasCommand,
    floors: floorsCommand,
    labels: labelsCommand,
    services: servicesCommand,
    integrations: integrationsCommand,
    repairs: repairsCommand
  },
  docs: {
    brief:
      'Read entities, devices, areas, floors, labels, services, integrations and repairs from Home Assistant',
    fullDescription: `Read entities, devices, areas, floors, labels, services, integrations and repairs from Home Assistant

Reads from the active context over the WebSocket API; SSH is not needed.
Without an id a command prints an array sorted by "id". With an id it prints that one item
in full. Items refer to each other by id, so an "area", "device", "floor" or "labels" value
can be passed to another command. Zones are entities: \`get entities --domain zone\`.`
  }
});
