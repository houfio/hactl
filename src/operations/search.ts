import { matchWords } from '../core/list.ts';
import { withHa, type ConnectionEnv } from '../ha/http.ts';
import { searchKinds, searchKindNames } from '../kinds/index.ts';
import type { SearchItem } from '../kinds/kind.ts';

export const defaultLimit = 20;

export interface SearchFlags {
  readonly type?: readonly string[];
  readonly limit?: number;
}

/** 4 exact id, 3 id prefix, 2 exact name, 1 all tokens somewhere. */
function score({ id, name }: SearchItem, query: string): number {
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

export async function search(deps: ConnectionEnv, flags: SearchFlags, query: string) {
  const trimmed = query.trim().toLowerCase();
  const matches = matchWords(trimmed);
  const wanted = new Set<string>(flags.type ?? searchKindNames);
  const limit = flags.limit ?? defaultLimit;
  return withHa(deps, async (env) => {
    const groups = await Promise.all(
      searchKinds
        .filter((kind) => wanted.has(kind.name))
        .map(async (kind) =>
          (await kind.search(env)).filter(matches).map((item) => ({
            type: kind.name,
            id: item.id,
            name: item.name,
            state: item.state,
            area: item.area,
            score: score(item, trimmed)
          }))
        )
    );
    const hits = groups
      .flat()
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
      .slice(0, limit);
    return hits;
  });
}
