import type { Command } from '@commander-js/extra-typings';
import { type HactlContext, printJson } from '../cli/context.ts';
import { positiveInteger } from '../cli/flags.ts';
import { page } from '../cli/page.ts';
import { UsageError } from '../core/errors.ts';
import { defaultSearchKinds, searchKindNames } from '../kinds/index.ts';
import { search, defaultLimit } from '../operations/search.ts';

export function addSearchCommand(parent: Command, ctx: HactlContext) {
  parent
    .command('search')
    .summary('Find resources or search stored configuration')
    .configureHelp(
      page({
        notice: `Pass kind and id to hactl get <kind> <id>. For links, see hactl related --help.`,
        examples: [
          `hactl search kitchen`,
          `hactl search sensor.outdoor --config --kind script`,
          `hactl search "kitchen ceiling" --kind entity`,
          `hactl search sensor --kind entity --kind service --limit 5`
        ],
        details: `Default kinds: ${defaultSearchKinds.join(', ')}.
Use --kind statistic explicitly to search Recorder IDs, names, sources and units (not samples or --config).
Every whitespace-separated word in <query> must occur in the result's
ID, name, area ID or name, entity integration, description or aliases (area and floor results),
matching case-insensitively. For an integration the entry ID, title or domain is
searched. Also matches editor runtime IDs, helper entity IDs and dashboard titles. Only stored editor items are returned. Editor and helper reads may need admin access. Scores: 4 for an exact ID, 3 for an ID prefix, 2 for an exact name, 1
otherwise. Higher scores first, ties by ID then kind.

Prints a JSON array of {"kind", "id", "name", "state", "area", "score"} with
absent fields omitted, or []. "state" appears only for entities. "area" is the
area ID. The entity set matches \`hactl get entity\` (entities with a state,
hidden included).
--config searches saved text instead of metadata. All words must occur in one
string, including template text. Requires admin access; covers listed stored
automations, scripts, scenes and named storage dashboard bodies, not YAML-only
items. Returns one hit per document with sorted "paths" (keys and [indexes],
$ for root text), never snippets. A failed read fails the scan. Use
hactl related <kind> <id> --references for structured references and static
template evidence in HA. Use --workspace instead of --references to inspect local files.
--kind narrows the kinds searched (repeatable). Use get <kind> --search for the same matching with structured filters, native order, --count and no default limit.`
      })
    )
    .argument('<query>', 'Search text')
    .option('--config', 'Search stored configuration text instead of metadata')
    .option(
      '--kind <kind>',
      'Only this resource kind (repeatable)',
      (value: string, previous: string[] = []) => {
        if (!searchKindNames.includes(value))
          throw new UsageError(`--kind must be one of ${searchKindNames.join(', ')}`);
        return [...previous, value];
      }
    )
    .option(
      '--limit <items>',
      `Print at most this many results (positive whole number, default ${defaultLimit})`,
      positiveInteger('--limit')
    )
    .action(async (query, flags) => {
      printJson(ctx, await search(ctx, flags, query));
    });
}
