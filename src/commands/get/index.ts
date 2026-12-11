import { buildRouteMap } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { blueprintsCommand } from './blueprints.ts';
import { componentsCommand } from './components.ts';
import { configRoutes } from './configs.ts';
import { dashboardsCommand } from './dashboards.ts';
import { devicesCommand } from './devices.ts';
import { entitiesCommand } from './entities.ts';
import { exposedEntitiesCommand } from './exposed-entities.ts';
import { helpersCommand } from './helpers.ts';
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
  | 'exposed-entities'
  | 'blueprints'
  | 'automations'
  | 'scripts'
  | 'scenes'
  | 'dashboards'
  | 'components'
  | 'helpers';

export const getRoutes = buildRouteMap<Resource, HactlContext>({
  routes: {
    entities: entitiesCommand,
    devices: devicesCommand,
    ...registryRoutes,
    services: servicesCommand,
    integrations: integrationsCommand,
    repairs: repairsCommand,
    'exposed-entities': exposedEntitiesCommand,
    blueprints: blueprintsCommand,
    ...configRoutes,
    dashboards: dashboardsCommand,
    components: componentsCommand,
    helpers: helpersCommand
  },
  docs: {
    brief: 'Read resources from Home Assistant',
    fullDescription: `Read resources from Home Assistant

Read entities, devices, areas, floors, labels, services, integrations, Repairs issues,
entities exposed to voice assistants, blueprints, named dashboards, helpers, installed
custom components and automation, script and scene configs. Custom components are read
over the context's SSH route. Fetching stored automation, script and scene configs, the
exposure list and blueprints needs an admin token (see
\`hactl get automations --help\`).
Without an ID, a command prints a JSON array of summaries sorted by "id". Automations,
scripts and scenes sort by "entity", as a summary may have no config "id". With an ID
it prints one JSON object or fails with not_found. --limit caps a list. --count prints
{"count": n}. Neither works with an ID, and they cannot be combined.
Items refer to each other by ID, so an "area", "device", "floor", an entry in "labels"
or a component domain can be passed to another command. Zones are entities:
\`hactl get entities --domain zone\`.`
  }
});
