import { buildRouteMap } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { configRoutes } from './configs.ts';
import { dashboardsCommand } from './dashboards.ts';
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
  | 'repairs'
  | 'automations'
  | 'scripts'
  | 'scenes'
  | 'dashboards';

export const getRoutes = buildRouteMap<Resource, HactlContext>({
  routes: {
    entities: entitiesCommand,
    devices: devicesCommand,
    ...registryRoutes,
    services: servicesCommand,
    integrations: integrationsCommand,
    repairs: repairsCommand,
    ...configRoutes,
    dashboards: dashboardsCommand
  },
  docs: {
    brief: 'Read resources from Home Assistant',
    fullDescription: `Read resources from Home Assistant

Read entities, devices, areas, floors, labels, services, integrations, Repairs issues,
named dashboards and automation, script and scene configs from the active context. SSH
is not needed; fetching stored automation, script and scene configs needs an admin token
(see \`hactl get automations --help\`).
Without an ID, a command prints a JSON array of summaries sorted by "id" — automations,
scripts and scenes sort by "entity" instead, as a summary may have no config "id". With an
ID, it prints one JSON object, or fails with not_found if no item matches. --limit caps a list;
--count prints {"count": n} instead. Neither works with an ID, and they cannot be combined.
Items refer to each other by ID, so an "area", "device", "floor" or an entry in "labels"
can be passed to another command. Zones are entities: \`hactl get entities --domain zone\`.`
  }
});
