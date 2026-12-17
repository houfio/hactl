import type { HaReader } from '../ha/http.ts';
import type { HaSession } from '../ha/websocket.ts';
import { kinds } from '../kinds/index.ts';
import type { Reference } from './store.ts';

export type ReferenceLookup = (kind: string, id: string) => Promise<boolean>;

const sources = new Map(kinds.map((kind) => [kind.name, kind.reference]));

export function referenceLocation({ path, kind, id }: Reference) {
  return { path, target: { kind, id } };
}

/** Share reads across documents without requiring optional integrations for unrelated fields. */
export function liveReferences(session: HaSession, read: HaReader): ReferenceLookup {
  const cache = new Map<string, Promise<ReadonlySet<string>>>();
  return async (kind, id) => {
    let ids = cache.get(kind);
    if (!ids) {
      const source = sources.get(kind);
      if (!source) throw new Error(`Unknown reference kind ${kind}`);
      ids = source.ids({ session, read });
      cache.set(kind, ids);
    }
    return (await ids).has(id);
  };
}

export async function unknownRefs<T extends Reference>(
  refs: readonly T[],
  has: ReferenceLookup
): Promise<T[]> {
  const known = await Promise.all(
    refs.map(
      async ({ kind, id, fallback }) =>
        (await has(kind, id)) || (fallback !== undefined && has(fallback, id))
    )
  );
  return refs.filter((_, i) => !known[i]);
}
