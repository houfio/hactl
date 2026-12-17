import { unknownRefs, type ReferenceLookup } from '../apply/refs.ts';
import { mapWithLimit } from '../core/util.ts';
import { kinds, referenceRules } from '../kinds/index.ts';
import type { DocumentSource, GetEnv } from '../kinds/kind.ts';

const sources = kinds.flatMap(({ name, documents }) =>
  documents ? [{ kind: name, ...documents }] : []
);
export const documentKinds = sources.map((source) => source.kind);

export async function scanDocuments<T>(
  env: GetEnv,
  selected: ReadonlySet<string>,
  inspect: (source: (typeof sources)[number], item: DocumentSource, body: unknown) => T[]
) {
  const inventories = await Promise.all(
    sources
      .filter((source) => selected.has(source.kind))
      .map(async (source) => {
        const items = await source.list(env);
        return [...new Map(items.map((item) => [item.id, item])).values()].map((item) => ({
          source,
          item
        }));
      })
  );
  const results = await mapWithLimit(inventories.flat(), 8, async ({ source, item }) => {
    const body = await item.load();
    return body === null ? [] : inspect(source, item, body);
  });
  return results.flat();
}

export async function documentReferences(env: GetEnv, hasReference?: ReferenceLookup) {
  const refs = await scanDocuments(
    env,
    new Set(documentKinds),
    ({ kind, references }, { id }, body) =>
      references(body, referenceRules).map((ref) => Object.assign({ source: { kind, id } }, ref))
  );
  const selected = hasReference ? await unknownRefs(refs, hasReference) : refs;
  const rows = selected.map(({ source, path, kind, id }) => ({
    kind: source.kind,
    id: source.id,
    path,
    target: { kind, id }
  }));
  const unique = new Map(rows.map((row) => [JSON.stringify(row), row]));
  return [...unique.values()].sort(
    (a, b) =>
      a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id) || a.path.localeCompare(b.path)
  );
}
