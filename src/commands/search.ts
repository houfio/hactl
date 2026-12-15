import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../cli/context.ts';
import { printJson } from '../cli/context.ts';
import { listFlags } from '../cli/list.ts';
import { page } from '../cli/page.ts';
import { searchKindNames } from '../kinds/index.ts';
import { search, type SearchFlags, defaultLimit } from '../operations/search.ts';

export const searchCommand = buildCommand<SearchFlags, [string], HactlContext>({
  docs: {
    brief: 'Search Home Assistant resources by text',
    fullDescription: page({
      notice: `Use hactl get --help to match each result type to a collection. For links, see hactl related --help.`,
      examples: [
        `hactl search kitchen`,
        `hactl search "kitchen ceiling" --type entity`,
        `hactl search sensor --type entity --type service --limit 5`
      ],
      details: `Default kinds: ${searchKindNames.join(', ')}. Every whitespace-separated word in <query> must occur in the result's
ID, name, area ID or name, description or aliases (area and floor results),
matching case-insensitively. For an integration the entry ID, title or domain is
searched. Scores: 4 for an exact ID, 3 for an ID prefix, 2 for an exact name, 1
otherwise. Higher scores first, ties by ID.

Prints a JSON array of {"type", "id", "name", "state", "area", "score"} with
absent fields omitted, or []. "state" appears only for entities. "area" is the
area ID. The entity set matches \`hactl get entities\` (entities with a state,
hidden included).
--type narrows the kinds searched (repeatable).`
    })
  },
  parameters: {
    flags: {
      type: {
        kind: 'enum',
        values: searchKindNames,
        optional: true,
        variadic: true,
        brief: 'Only this resource kind (repeatable)'
      },
      limit: {
        ...listFlags.limit,
        brief: `Print at most this many results (positive whole number, default ${defaultLimit})`
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [{ brief: 'Search text', placeholder: 'query', parse: String }]
    }
  },
  async func(flags, query) {
    printJson(this, await search(this, flags, query));
  }
});
