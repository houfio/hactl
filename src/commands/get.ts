import { buildCommand, buildRouteMap } from '@stricli/core';
import { capabilityTable } from '../cli/capabilities.ts';
import { printJson, type HactlContext } from '../cli/context.ts';
import { listFlags, type ListFlags } from '../core/list.ts';
import { kinds } from '../kinds/index.ts';
import type { Kind } from '../kinds/kind.ts';

function buildGet(get: Kind['get']) {
  return buildCommand<ListFlags, [string | undefined], HactlContext>({
    docs: {
      brief: get.brief,
      fullDescription: `${get.brief}\n\n${get.help}`
    },
    parameters: {
      flags: { ...get.flags, ...listFlags },
      positional: {
        kind: 'tuple',
        parameters: [
          {
            brief: get.idBrief,
            placeholder: get.idPlaceholder ?? 'id',
            parse: String,
            optional: true
          }
        ]
      }
    },
    async func(this: HactlContext, flags, id) {
      printJson(this, await get.run(this, flags, id));
    }
  });
}
export const getRoutes = buildRouteMap<string, HactlContext>({
  routes: Object.fromEntries(kinds.map((kind) => [kind.plural, buildGet(kind.get)])),
  docs: {
    brief: 'Read resources from Home Assistant',
    fullDescription: `Read resources from Home Assistant

Read entities, devices, areas, floors, labels, services, integrations, Repairs issues,
named dashboards, helpers, installed custom components and automation, script and
scene configs. Custom components are read
over the context's SSH route. Fetching stored automation, script and scene configs
needs an admin token (see
\`hactl get automations --help\`).
Without an ID, a command prints a JSON array of summaries sorted by "id". Automations,
scripts and scenes sort by "entity", as a summary may have no config "id". With an ID
it prints one JSON object or fails with not_found. --limit caps a list. --count prints
{"count": n}. Neither works with an ID, and they cannot be combined.
Items refer to each other by ID, so an "area", "device", "floor", an entry in "labels"
or a component domain can be passed to another command. Zones are entities:
\`hactl get entities --domain zone\`.

Per-kind capabilities:

${capabilityTable()}`
  }
});
