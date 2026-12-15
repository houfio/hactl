import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../cli/context.ts';
import { printJson } from '../cli/context.ts';
import { page } from '../cli/page.ts';
import { UsageError } from '../core/errors.ts';
import { listFlags } from '../core/list.ts';
import { withHa, type HaReader } from '../ha/http.ts';
import type { HaSession } from '../ha/websocket.ts';
import { searchKinds, searchKindNames } from '../kinds/index.ts';
import type { SearchItem } from '../kinds/kind.ts';

const defaultLimit = 20;

interface SearchFlags {
  readonly type?: readonly string[];
  readonly limit?: number;
}

interface Item {
  readonly type: string;
  readonly id: string;
  readonly name: string | undefined;
  readonly state: string | undefined;
  readonly area: string | undefined;
  /** Lowercased id/name/aliases/area/description values a token may match. */
  readonly fields: readonly string[];
}

/** 4 exact id, 3 id prefix, 2 exact name, 1 all tokens somewhere. */
function score({ id, name }: Item, query: string): number {
  if (id.toLowerCase() === query) {
    return 4;
  }
  if (id.toLowerCase().startsWith(query)) {
    return 3;
  }
  if (name?.toLowerCase() === query) {
    return 2;
  }
  return 1;
}

function lower(values: readonly (string | undefined)[]): string[] {
  return values.flatMap((value) => (value === undefined ? [] : [value.toLowerCase()]));
}

async function collect(
  session: HaSession,
  read: HaReader,
  wanted: ReadonlySet<string>
): Promise<Item[]> {
  const env = { session, read };
  const found = await Promise.all(
    searchKinds
      .filter((entry) => wanted.has(entry.name))
      .map(async (kind) =>
        (await kind.search(env)).map(({ id, name, state, area, texts }: SearchItem): Item => ({
          type: kind.name,
          id,
          name,
          state,
          area,
          fields: lower([id, name, ...texts])
        }))
      )
  );
  return found.flat();
}

export const searchCommand = buildCommand<SearchFlags, [string], HactlContext>({
  docs: {
    brief: 'Search Home Assistant resources by text',
    fullDescription: page({
      notice: `Use the returned type and id with hactl related or inspect an ID with hactl get.`,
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
    const trimmed = query.trim();
    if (trimmed === '') {
      throw new UsageError('the query cannot be empty');
    }
    const tokens = trimmed.toLowerCase().split(/\s+/);
    const wanted = new Set<string>(flags.type ?? searchKindNames);
    const limit = flags.limit ?? defaultLimit;
    await withHa(this, async ({ session, read }) => {
      const items = await collect(session, read, wanted);
      const hits = items
        .filter((item) => tokens.every((word) => item.fields.some((f) => f.includes(word))))
        .map((item) => ({
          type: item.type,
          id: item.id,
          name: item.name,
          state: item.state,
          area: item.area,
          score: score(item, trimmed.toLowerCase())
        }))
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
        .slice(0, limit);
      printJson(this, hits);
    });
  }
});
