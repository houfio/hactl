import { haReader } from '../ha/http.ts';
import type { HaSession } from '../ha/websocket.ts';
import { kinds } from '../kinds/index.ts';
import type { Kind, KindReference } from '../kinds/kind.ts';
import type { Reference } from './store.ts';

/** The live ids per referenceable kind, keyed by kind name. */
export type ReferenceSets = Readonly<Record<string, ReadonlySet<string>>>;

const referenced = kinds.filter(
  (kind): kind is Kind & { readonly reference: KindReference } => kind.reference !== undefined
);

/** The ids a config may refer to, per kind that declares `reference.ids`. */
export async function liveReferences(
  session: HaSession,
  read = haReader(session)
): Promise<ReferenceSets> {
  const env = { session, read };
  const entries = await Promise.all(
    referenced.map(async (kind) => [kind.name, await kind.reference.ids(env)] as const)
  );
  return Object.fromEntries(entries);
}

export const unknownRefs = (refs: readonly Reference[], sets: ReferenceSets): Reference[] =>
  refs.filter((ref) => sets[ref.kind]?.has(ref.id) !== true);
