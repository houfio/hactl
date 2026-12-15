import { NotFoundError } from '../core/errors.ts';
import { withHa, type ConnectionEnv } from '../ha/http.ts';
import { relatedOf, renameKinds } from '../ha/related.ts';
import type { Kind } from '../kinds/kind.ts';

export type RelatedKind = Kind & { readonly related: NonNullable<Kind['related']> };

export async function relatedResources(deps: ConnectionEnv, kind: RelatedKind, id: string) {
  kind.related.checkId?.(id);
  return withHa(deps, async ({ session, read }) => {
    if (!(await kind.related.ids({ session, read })).has(id)) {
      throw new NotFoundError(`${kind.name} "${id}" does not exist`);
    }
    const related = renameKinds(await relatedOf(session, kind.related.itemType ?? kind.name, id));
    return Object.fromEntries(Object.entries(related).filter(([, ids]) => ids.length > 0));
  });
}
