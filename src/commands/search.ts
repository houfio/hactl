import type { Command } from '@commander-js/extra-typings';
import { type HactlContext, printJson } from '../cli/context.ts';
import { positiveInteger } from '../cli/flags.ts';
import { page } from '../cli/page.ts';
import { UsageError } from '../core/errors.ts';
import { searchKindNames } from '../kinds/index.ts';
import { search, defaultLimit } from '../operations/search.ts';

export function registerSearch(parent: Command, ctx: HactlContext) {
  parent
    .command('search')
    .summary('Search Home Assistant resources by text')
    .description(
      page({
        notice: `Use hactl get --help to match each result type to a collection. For links, see hactl related --help.`,
        examples: [
          `hactl search kitchen`,
          `hactl search "kitchen ceiling" --type entity`,
          `hactl search sensor --type entity --type service --limit 5`
        ],
        details: `Default kinds: ${searchKindNames.join(', ')}. Every whitespace-separated word in <query> must occur in the result's
ID, name, area ID or name, entity integration, description or aliases (area and floor results),
matching case-insensitively. For an integration the entry ID, title or domain is
searched. Scores: 4 for an exact ID, 3 for an ID prefix, 2 for an exact name, 1
otherwise. Higher scores first, ties by ID.

Prints a JSON array of {"type", "id", "name", "state", "area", "score"} with
absent fields omitted, or []. "state" appears only for entities. "area" is the
area ID. The entity set matches \`hactl get entities\` (entities with a state,
hidden included).
--type narrows the kinds searched (repeatable). Use get <plural> --search for the same matching with structured filters, native order, --count and no default limit. Use get helpers --search for helpers.`
      })
    )
    .argument('<query>', 'Search text')
    .option(
      '--type <type>',
      'Only this resource kind (repeatable)',
      (value: string, previous: string[] = []) => {
        if (!searchKindNames.includes(value))
          throw new UsageError(`--type must be one of ${searchKindNames.join(', ')}`);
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
