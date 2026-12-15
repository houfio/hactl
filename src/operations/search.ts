import { UsageError } from '../core/errors.ts';
import { withHa, type HaReader, type ConnectionEnv } from '../ha/http.ts';
import type { HaSession } from '../ha/websocket.ts';
import { searchKinds, searchKindNames } from '../kinds/index.ts';
import type { SearchItem } from '../kinds/kind.ts';

export const defaultLimit = 20;

export interface SearchFlags {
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

export async function search(deps: ConnectionEnv, flags: SearchFlags, query: string) {
  const trimmed = query.trim();
  if (trimmed === '') {
    throw new UsageError('the query cannot be empty');
  }
  const tokens = trimmed.toLowerCase().split(/\s+/);
  const wanted = new Set<string>(flags.type ?? searchKindNames);
  const limit = flags.limit ?? defaultLimit;
  return withHa(deps, async ({ session, read }) => {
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
    return hits;
  });
}
