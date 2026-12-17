import type { ResourceEnv } from '../apply/types.ts';
import { ConflictError, NotFoundError } from '../core/errors.ts';
import { withHa, type ConnectionEnv } from '../ha/http.ts';
import { relatedOf, renameKinds } from '../ha/related.ts';
import { relatedKinds } from '../kinds/index.ts';
import type { Kind } from '../kinds/kind.ts';
import { deployedEvidence, evidenceReport, workspaceEvidence } from './evidence.ts';

export async function reverseReferences(
  context: ResourceEnv,
  kind: string,
  id: string,
  workspace = false
) {
  if (workspace) return evidenceReport(kind, id, 'workspace', await workspaceEvidence(context.cwd));
  return withHa(context, async (ha) => {
    const { documents, skipped } = await deployedEvidence({ ...ha, context });
    return evidenceReport(kind, id, 'deployed', documents, skipped);
  });
}

export type RelatedKind = Kind & { readonly related: NonNullable<Kind['related']> };

export async function relatedResources(deps: ConnectionEnv, kind: RelatedKind, id: string) {
  return withHa(deps, async (env) => {
    const { related } = kind;
    let target = id;
    if ('identities' in related) {
      const matches = (await related.identities(env)).filter((row) => row.id === id);
      if (matches.length > 1)
        throw new ConflictError(`Multiple runtime entities for ${kind.name} "${id}"`);
      if (!matches[0]) throw new NotFoundError(`No runtime entity for ${kind.name} "${id}"`);
      target = matches[0].entity;
    } else if (!(await related.ids(env)).has(id)) {
      throw new NotFoundError(`${kind.name} "${id}" does not exist`);
    }
    const groups = renameKinds(await relatedOf(env.session, related.itemType ?? kind.name, target));
    const result = new Map<string, Set<string>>();
    await Promise.all(
      Object.entries(groups).map(async ([name, ids]) => {
        const spec = relatedKinds.find((k) => k.name === name)?.related;
        const mapped =
          spec && 'identities' in spec && ids.length
            ? new Map((await spec.identities(env)).map((row) => [row.entity, row.id]))
            : undefined;
        for (const runtime of ids) {
          const config = mapped?.get(runtime);
          const key = mapped && !config ? 'entity' : name;
          const values = result.get(key) ?? new Set<string>();
          values.add(config ?? runtime);
          result.set(key, values);
        }
      })
    );
    return Object.fromEntries(
      [...result]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, ids]) => [name, [...ids].sort()])
    );
  });
}
