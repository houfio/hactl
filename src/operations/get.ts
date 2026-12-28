import type { ResourceEnv } from '../apply/types.ts';
import { ConflictError, NotFoundError, UsageError } from '../core/errors.ts';
import { checkListFlags, findById, pick, type ListFlags } from '../core/list.ts';
import { withHa } from '../ha/http.ts';
import type { Kind, KindGet, KindGetBase } from '../kinds/kind.ts';
import { resolveActiveContext } from '../local/active.ts';

export function getResource<F extends ListFlags, I extends { readonly id?: string | undefined }>(
  name: string,
  get: KindGet<F, I>,
  file?: Kind['write']
) {
  return async (context: ResourceEnv, flags: F & { readonly config?: boolean }, id?: string) => {
    if (flags.config) {
      if (
        !file ||
        id === undefined ||
        Object.entries(flags).some(
          ([key, value]) => key !== 'config' && value !== undefined && value !== false
        )
      ) {
        throw new UsageError('--config requires one ID and cannot be combined with other options');
      }
      file.checkId(id);
      const active = await resolveActiveContext(context, 'read', file.usesSsh ? 'both' : 'api');
      return withHa(
        context,
        async (ha) => {
          const live = await file.read({ context, ...ha }, id);
          if (live.absent) throw new NotFoundError(`${name} "${id}" not found`);
          if (live.readOnly) throw new ConflictError(`${name} "${id}" is ${live.readOnly}`);
          return file.exported?.(live.form) ?? live.form;
        },
        active
      );
    }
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
      const active = await resolveActiveContext(context, 'read', 'ssh');
      return run({ context, active }, get);
    }
    return withHa(context, async ({ session, active, read }) =>
      run({ context, active, session, read }, get)
    );
  };
}
