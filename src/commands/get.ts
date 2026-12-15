import { type FlagParametersForType, buildCommand, buildRouteMap } from '@stricli/core';
import { capabilityTable } from '../cli/capabilities.ts';
import { printJson, type HactlContext } from '../cli/context.ts';
import { listFlags } from '../cli/list.ts';
import { page } from '../cli/page.ts';
import type { ListFlags } from '../core/list.ts';
import { kinds } from '../kinds/index.ts';
import type { Kind, KindGet, ResourceFilter } from '../kinds/kind.ts';
import { getResource } from '../operations/get.ts';

function buildGet({ name, withReader, plural }: Kind) {
  return withReader(
    <F extends ListFlags, I extends { readonly id?: string | undefined }>(get: KindGet<F, I>) => {
      const run = getResource(name, get);
      const filters = Object.fromEntries(
        Object.entries((get.flags as Record<string, ResourceFilter> | undefined) ?? {}).map(
          ([key, f]) => [
            key,
            {
              optional: true,
              brief: f.brief,
              ...(f.type === 'text'
                ? { kind: 'parsed', parse: String, placeholder: f.placeholder }
                : f.type === 'choice'
                  ? { kind: 'enum', values: f.values }
                  : { kind: 'boolean' })
            }
          ]
        )
      );
      return buildCommand<F, [string | undefined], HactlContext>({
        docs: {
          brief: get.brief,
          fullDescription: page({
            examples: get.examples ?? [`hactl get ${plural}`],
            notice: get.notice,
            details: get.help
          })
        },
        parameters: {
          // Object.fromEntries loses the correspondence between each key and its parser.
          flags: { ...filters, ...listFlags } as FlagParametersForType<F, HactlContext>,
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
          printJson(this, await run(this, flags, id));
        }
      });
    }
  );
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
