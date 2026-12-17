import type { Command } from '@commander-js/extra-typings';
import { type HactlContext, printJson } from '../cli/context.ts';
import { page } from '../cli/page.ts';
import { UsageError } from '../core/errors.ts';
import { joinOr } from '../core/util.ts';
import { kinds, relatedKinds, relatedKindNames } from '../kinds/index.ts';
import { relatedResources, reverseReferences, type RelatedKind } from '../operations/related.ts';

function parseKind(input: string): RelatedKind {
  const kind = relatedKinds.find((entry) => entry.name === input);
  if (kind === undefined) {
    throw new UsageError(`<kind> must be one of ${relatedKindNames.join(', ')}, not "${input}"`);
  }
  return kind;
}

const kindBrief = `Resource kind: ${joinOr(relatedKindNames)}`;
const targets = kinds.filter((k) => k.reference).map((k) => k.name);

export function addRelatedCommand(parent: Command, ctx: HactlContext) {
  parent
    .command('related')
    .summary('Follow relationships and find reverse references')
    .configureHelp(
      page({
        examples: [
          `hactl related entity light.kitchen`,
          `hactl related entity light.kitchen --references`,
          `hactl related device 3b85b62854284a0891d755d769367098`,
          `hactl related automation evening_lights`
        ],
        details: `JSON: a sorted ID array per related kind. Empty kinds are omitted; no relations gives {}.

--references instead returns sorted unique [{kind,id,path}] source locations for
literal ${joinOr(targets)} IDs, even missing ones. Requires admin access.
Scans listed stored automations, scripts, scenes and named storage dashboards,
not YAML-only items, templates or free text. No SSH. Failed reads abort the scan.

Use editor config IDs for automation, script and scene. Runtime-only items appear under entity.
For integration give a config entry ID from
\`hactl get integration\`. In the output, "integration" lists config entry IDs
and "domain" lists integration domains such as "hue". An unsupported kind fails usage_error. Unknown IDs fail not_found and ambiguous mappings fail conflict.`,
        related: 'Use hactl search --config to find text in templates, not just literal references.'
      })
    )
    .option('--references', 'Find stored literal references instead of HA relationships')
    .argument('<kind>', kindBrief)
    .argument('<id>', 'Resource ID to inspect')
    .action(async (kind, id, flags) => {
      if (flags.references && !targets.includes(kind))
        throw new UsageError(`--references requires ${joinOr(targets)}`);
      printJson(
        ctx,
        flags.references
          ? await reverseReferences(ctx, kind, id)
          : await relatedResources(ctx, parseKind(kind), id)
      );
    });
}
