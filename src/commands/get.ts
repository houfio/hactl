import { buildCommand, buildRouteMap } from '@stricli/core';
import { capabilityTable } from '../cli/capabilities.ts';
import { printJson, type HactlContext } from '../cli/context.ts';
import { page } from '../cli/page.ts';
import { listFlags, type ListFlags } from '../core/list.ts';
import { kinds } from '../kinds/index.ts';
import type { Kind } from '../kinds/kind.ts';

function buildGet({ get, plural }: Kind) {
  return buildCommand<ListFlags, [string | undefined], HactlContext>({
    docs: {
      brief: get.brief,
      fullDescription: page({
        examples: get.examples ?? [`hactl get ${plural}`],
        notice: get.notice,
        details: get.help
      })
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
  routes: Object.fromEntries(kinds.map((kind) => [kind.plural, buildGet(kind)])),
  docs: {
    brief: 'Read resources from Home Assistant',
    fullDescription: `Without an ID: JSON summaries sorted by id, or by entity for automations,
scripts and scenes. Use --limit for a shorter list or --count for a total.
With an ID: one JSON object or not_found. Neither list option accepts an ID.

Use hactl search to find IDs and hactl related to follow links. Zones are
entities: hactl get entities --domain zone. Stored editor configs need an admin
token. Components require SSH. For edits: hactl apply <kind> --help.

${capabilityTable()}`
  }
});
