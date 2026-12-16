import type { Command } from '@commander-js/extra-typings';
import { type HactlContext, printJson } from '../cli/context.ts';
import { page } from '../cli/page.ts';
import { UsageError } from '../core/errors.ts';
import { joinOr } from '../core/util.ts';
import { relatedKinds, relatedKindNames } from '../kinds/index.ts';
import { relatedResources, type RelatedKind } from '../operations/related.ts';

function parseKind(input: string): RelatedKind {
  const kind = relatedKinds.find((entry) => entry.name === input);
  if (kind === undefined) {
    throw new UsageError(`<kind> must be one of ${relatedKindNames.join(', ')}, not "${input}"`);
  }
  return kind;
}

const kindBrief = `Resource kind: ${joinOr(relatedKindNames)}`;

export function registerRelated(parent: Command, ctx: HactlContext) {
  parent
    .command('related')
    .summary('List resources related to a target')
    .description(
      page({
        examples: [
          `hactl related entity light.kitchen`,
          `hactl related device 3b85b62854284a0891d755d769367098`,
          `hactl related automation automation.evening_lights`
        ],
        details: `JSON: a sorted ID array per related kind. Empty kinds are omitted; no relations gives {}.

For automation, script and scene give an entity ID in that domain, such as
automation.evening_lights. For integration give a config entry ID from
\`hactl get integrations\`. In the output, "integration" lists config entry IDs
and "domain" lists integration domains such as "hue". An unsupported kind or a
mismatched domain fails usage_error. An unknown ID fails not_found.`
      })
    )
    .argument('<kind>', kindBrief, parseKind)
    .argument('<id>', 'Resource ID to inspect')
    .action(async (kind, id) => {
      printJson(ctx, await relatedResources(ctx, kind, id));
    });
}
