import { buildRouteMap } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { devicesCommand } from './devices.ts';
import { entitiesCommand } from './entities.ts';
import { integrationsCommand } from './integrations.ts';
import { registryRoutes } from './registries.ts';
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
    ...registryRoutes,
    services: servicesCommand,
    integrations: integrationsCommand,
    repairs: repairsCommand
  },
  docs: {
    brief:
      'Read entities, devices, areas, floors, labels, services, integrations and repairs from Home Assistant',
    fullDescription: `Read entities, devices, areas, floors, labels, services, integrations and repairs from Home Assistant

Reads from the active context over the WebSocket API; SSH is not needed.
Without an id, a command prints a JSON array of summaries sorted by "id". With an id, it
prints one JSON object, or fails with not_found if no item matches. --limit caps a list;
--count prints {"count": n} instead. Neither combines with an id or each other.
Items refer to each other by id, so an "area", "device", "floor" or an entry in "labels"
can be passed to another command. Zones are entities: \`hactl get entities --domain zone\`.`
  }
});
