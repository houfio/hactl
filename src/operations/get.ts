import type { ApplyEnv } from '../apply/types.ts';
import { checkListFlags, findById, pick, type ListFlags } from '../core/list.ts';
import { withHa, type ConnectionEnv } from '../ha/http.ts';
import type { KindGet, KindGetBase } from '../kinds/kind.ts';
import { resolveActiveContext } from '../local/active.ts';
export type ResourceEnv = ConnectionEnv & ApplyEnv['context'];
export function getResource<F extends ListFlags, I extends { readonly id?: string | undefined }>(
  name: string,
  get: KindGet<F, I>
) {
  return async (context: ResourceEnv, flags: F, id?: string) => {
    checkListFlags(flags, id);
    get.check?.(flags, id);
    const run = async <E>(env: E, spec: KindGetBase<F, I, E>): Promise<unknown> => {
      if (id !== undefined && spec.one !== undefined) {
        const value = await spec.one(env, id, flags);
        if (value !== undefined) {
          return value;
        }
      }
      const items = await spec.list(env, flags, id);
      if (id !== undefined) {
        return findById(items, id, spec.itemLabel ?? name);
      }
      if (flags.count === true) {
        return { count: items.length };
      }
      const listed = flags.limit === undefined ? items : items.slice(0, flags.limit);
      const enriched = spec.enrich === undefined ? listed : await spec.enrich(env, listed);
      return enriched.map((item) => pick(item, spec.summary));
    };
    if (get.ssh === true) {
      const active = await resolveActiveContext(context);
      return run({ context, active }, get);
    }
    return withHa(context, async ({ session, active, read }) =>
      run({ context, active, session, read }, get)
    );
  };
}
