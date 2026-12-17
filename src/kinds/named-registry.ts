import { filterSearch, searchFlag, type ListFlags } from '../core/list.ts';
import type { ReadResults } from '../ha/schemas.ts';
import { defineKind, type HaEnv } from './kind.ts';
import { type NamedRegistry, registryEditHelp, registrySync, registryWrite } from './registry.ts';

export function namedRegistry<
  const N extends NamedRegistry,
  I extends { id: string; name: string }
>(
  name: N,
  spec: {
    list(entries: ReadResults[`${N}Registry`]): I[];
    id(entry: ReadResults[`${N}Registry`][number]): string;
    summary: readonly (keyof I & string)[];
    details: string;
    search: string;
    texts(item: I): readonly (string | undefined)[];
    example: string;
    order: number;
    syncOrder: number;
  }
) {
  const plural = `${name}s`;
  const registry = `${name}Registry` as const;
  const ids = async ({ read }: HaEnv) => new Set((await read(registry)).map(spec.id));
  const searchItem = (item: I) => ({ id: item.id, name: item.name, texts: spec.texts(item) });
  return defineKind({
    name,
    removedTargets: (id: string) => ({ targets: [{ kind: name, id }], complete: true }),
    get: {
      brief: `List ${plural}, or show one`,
      help: `Prints a JSON array sorted by "id", or [] if none exist. With an ID, prints one
object or fails with not_found.
Fields: ${spec.summary.map((field) => `"${field}"`).join(', ')}. An ID adds ${spec.details}.
Absent fields are omitted.

--limit caps the list. --count prints {"count": n}. Neither can be used with an ID,
and they cannot be combined.`,
      idBrief: `${name[0]?.toUpperCase()}${name.slice(1)} ID`,
      flags: { search: searchFlag(`ID, name and ${spec.search}`) },
      list: async ({ read }: HaEnv, flags: ListFlags & { search?: string }) =>
        filterSearch(spec.list(await read(registry)), flags.search, searchItem),
      summary: spec.summary
    },
    write: {
      order: spec.order,
      exampleId: spec.example.toLowerCase(),
      help: registryEditHelp(name),
      input: { type: 'file', example: `name: ${spec.example}` },
      ...registryWrite(name)
    },
    sync: registrySync(name, spec.syncOrder),
    reference: { keys: [`${name}_id`], ids },
    related: { ids },
    search: async ({ read }: HaEnv) => spec.list(await read(registry)).map(searchItem)
  });
}
