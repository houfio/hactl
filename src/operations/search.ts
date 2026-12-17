import type { ResourceEnv } from '../apply/types.ts';
import { UsageError } from '../core/errors.ts';
import { matchWords } from '../core/list.ts';
import { isObject, mapWithLimit } from '../core/util.ts';
import { withHa } from '../ha/http.ts';
import { searchKinds, defaultSearchKinds } from '../kinds/index.ts';
import type { SearchItem } from '../kinds/kind.ts';
import { documentKinds, scanDocuments } from './documents.ts';

export const defaultLimit = 20;

export interface SearchFlags {
  readonly config?: boolean;
  readonly kind?: readonly string[];
  readonly limit?: number;
}

function matchingPaths(body: unknown, words: string[]) {
  const paths = new Set<string>();
  function visit(value: unknown, path: string) {
    if (typeof value === 'string') {
      const text = value.toLowerCase();
      if (words.every((word) => text.includes(word))) paths.add(path || '$');
    } else if (Array.isArray(value)) {
      value.forEach((entry, i) => visit(entry, `${path}[${i}]`));
    } else if (isObject(value)) {
      for (const [key, entry] of Object.entries(value)) visit(entry, path ? `${path}.${key}` : key);
    }
  }
  visit(body, '');
  return [...paths].sort();
}

type Rank = { score: number; id: string; kind: string };
const ranked = (a: Rank, b: Rank) =>
  b.score - a.score || a.id.localeCompare(b.id) || a.kind.localeCompare(b.kind);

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

export async function search(deps: ResourceEnv, flags: SearchFlags, query: string) {
  const trimmed = query.trim().toLowerCase();
  const matches = matchWords(trimmed);
  const wanted = new Set<string>(flags.kind ?? (flags.config ? documentKinds : defaultSearchKinds));
  if (flags.config && [...wanted].some((kind) => !documentKinds.includes(kind)))
    throw new UsageError(`--config supports only ${documentKinds.join(', ')}`);
  const limit = flags.limit ?? defaultLimit;
  return withHa(deps, async (env) => {
    if (flags.config) {
      const words = trimmed.split(/\s+/);
      const results = await scanDocuments(
        { ...env, context: deps },
        wanted,
        ({ kind }, item, body) => {
          const paths = matchingPaths(body, words);
          return paths.length
            ? [{ kind, id: item.id, name: item.name, score: score(item, trimmed), paths }]
            : [];
        }
      );
      return results.sort(ranked).slice(0, limit);
    }
    const groups = await Promise.all(
      searchKinds
        .filter((kind) => wanted.has(kind.name))
        .map(async (kind) =>
          (await kind.search({ ...env, context: deps })).filter(matches).map((item) => ({
            verify: item.verify,
            kind: kind.name,
            id: item.id,
            name: item.name,
            state: item.state,
            area: item.area,
            score: score(item, trimmed)
          }))
        )
    );
    const hits = groups.flat().sort(ranked);
    const results = [];
    for (let i = 0; i < hits.length && results.length < limit;) {
      const batch = hits.slice(i, i + limit - results.length);
      i += batch.length;
      // eslint-disable-next-line no-await-in-loop -- Only probe candidates that can still make the cut.
      const checked = await mapWithLimit(batch, 8, async ({ verify, ...hit }) =>
        verify && !(await verify()) ? null : hit
      );
      for (const hit of checked) if (hit) results.push(hit);
    }
    return results;
  });
}
