import { type FlagParametersForType, buildCommand, buildRouteMap } from '@stricli/core';
import { capabilityTable } from '../cli/capabilities.ts';
import { printJson, type HactlContext } from '../cli/context.ts';
import { listFlags } from '../cli/list.ts';
import { page } from '../cli/page.ts';
import type { ListFlags } from '../core/list.ts';
import { kinds } from '../kinds/index.ts';
import type { Kind, KindGet, ResourceFilter } from '../kinds/kind.ts';
import { getResource } from '../operations/get.ts';

function buildGet({ name, withReader, plural, write, singleton }: Kind) {
  return withReader(
    <F extends ListFlags, I extends { readonly id?: string | undefined }>(get: KindGet<F, I>) => {
      const file = write?.input.type === 'file' ? write : undefined;
      const run = getResource(name, get, file);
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
      if (singleton)
        return buildCommand<{ config?: boolean }, [], HactlContext>({
          docs: {
            brief: get.brief,
            fullDescription: page({
              examples: get.examples ?? [`hactl get ${plural}`],
              notice: get.notice,
              details: get.help
            })
          },
          parameters: {
            flags: {
              config: {
                kind: 'boolean',
                optional: true,
                brief: 'Print only the editable JSON document for apply --file'
              }
            },
            positional: { kind: 'tuple', parameters: [] }
          },
          async func(this: HactlContext, flags) {
            printJson(this, await run(this, flags as F, singleton.id));
          }
        });
      return buildCommand<F, [string | undefined], HactlContext>({
        docs: {
          brief: get.brief,
          fullDescription: page({
            examples: get.examples ?? [`hactl get ${plural}`],
            notice: get.notice,
            details: file
              ? `${get.help}\n\nUse --config with one ID and no other options for editable JSON. Requires access to the stored configuration. Missing items fail with not_found and read-only items with conflict. No lock is created. Review for secrets before sharing.`
              : get.help
          })
        },
        parameters: {
          // Object.fromEntries loses the correspondence between each key and its parser.
          flags: {
            ...filters,
            ...listFlags,
            ...(file && {
              config: {
                kind: 'boolean',
                optional: true,
                brief:
                  'With an ID only: print the editable JSON for apply --file, without tracking it'
              }
            })
          } as FlagParametersForType<F, HactlContext>,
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
    fullDescription: `Singletons take no ID and return one object. For collections:
Without an ID: JSON summaries sorted by id, or by entity for automations,
scripts and scenes. Use --limit for a shorter list or --count for a total.
With an ID: one JSON object or not_found. Neither list option accepts an ID.

For kinds accepting apply --file, add --config to an ID to export only the
editable JSON document. No workspace or lock is created.

Use hactl search to find IDs and hactl related to follow links. Zones are
entities: hactl get entities --domain zone. Stored editor configs need an admin
token. Components require SSH. For edits: hactl apply <kind> --help.

${capabilityTable()}`
  }
});
