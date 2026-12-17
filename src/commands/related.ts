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

const targets = kinds.filter((k) => k.reference).map((k) => k.name);

export function addRelatedCommand(parent: Command, ctx: HactlContext) {
  parent
    .command('related')
    .usage(`<kind> <id>
       hactl related <kind> <id> --references
       hactl related <kind> <id> --workspace`)
    .summary('Follow relationships and find reverse references')
    .configureHelp(
      page({
        examples: [
          `hactl related entity light.kitchen`,
          `hactl related entity light.kitchen --references`,
          `hactl related entity light.kitchen --workspace`,
          `hactl related device 3b85b62854284a0891d755d769367098`,
          `hactl related automation evening_lights`
        ],
        details: `Without flags, HA relationships give a sorted JSON ID array per related kind. Empty kinds are omitted; no relations gives {}.

Choose --references or --workspace, not both. Both accept ${joinOr(targets)} IDs, even missing ones. Returns
{references, coverage}. Each match has kind, id, path, evidence (literal or
template), optional function, file and line. Deployed scans require admin
access for stored automations, scripts, scenes and named storage dashboards.
They include registry area, floor and label assignments and managed Energy
preferences. Unsupported Energy limits coverage; no preferences means no document.
Configured SSH also reads supported packages. Failed reads abort the scan.
--workspace instead reads present managed documents, registry assignments,
Energy statistic and price references and packages locally
without credentials. See hactl sync --help for workspace selection.

Statistic cards and statistics graphs with entity IDs match both entity and
statistic lookups. These are possible consumers: a retained series may still
work after entity removal. External series match only statistic lookups.
Registry assignments and Energy preferences contribute literal references only.

Coverage gives source, documents inspected, complete, unresolvedTemplates
and skipped locations with reasons. Missing SSH or unsupported package layouts
limit coverage. Finds static entity calls to states, is_state, state_attr,
is_state_attr, has_value, config_entry_id, expand, state filters and direct
dot or bracket access. This is a literal scan, not a syntax validator.
Imports and dynamic lookups can leave coverage incomplete.
Lines are omitted when offsets are uncertain. Never evaluates Jinja,
resolves secrets or follows includes. Complete covers supported forms only.
No matches do not prove a rename safe. Template hits are not write blockers.

For native relationships, use editor config IDs for automation, script and scene. Runtime-only items appear under entity.
For integration give a config entry ID from
\`hactl get integration\`. In the output, "integration" lists config entry IDs
and "domain" lists integration domains such as "hue". An unsupported kind fails usage_error. Unknown IDs fail not_found and ambiguous mappings fail conflict.`,
        related: 'Use hactl search --config to find text in templates, not just literal references.'
      })
    )
    .option('--references', 'Find literal and static template references in deployed configuration')
    .option('--workspace', 'Find references in local files without contacting HA')
    .argument(
      '<kind>',
      `Native relationships: ${joinOr(relatedKindNames)}. Reference targets: ${joinOr(targets)}`
    )
    .argument('<id>', 'Resource ID to inspect')
    .action(async (kind, id, flags) => {
      if (flags.workspace && flags.references)
        throw new UsageError(
          'Use --workspace alone for local files or --references alone for deployed configuration'
        );
      const reverse = flags.workspace || flags.references;
      if (reverse && !targets.includes(kind))
        throw new UsageError(`Reference lookup requires ${joinOr(targets)}`);
      printJson(
        ctx,
        reverse
          ? await reverseReferences(ctx, kind, id, flags.workspace)
          : await relatedResources(ctx, parseKind(kind), id)
      );
    });
}
