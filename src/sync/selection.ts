import { NotFoundError } from '../core/errors.ts';
import { syncKinds, type SyncKind } from '../kinds/index.ts';
import { watchItem, type Workspace } from './guard.ts';
import { notAWorkspace, type SyncLock } from './lock.ts';
import { checkTarget, scanWorkspace, type Target } from './workspace.ts';

/** The items a command works on: all of the workspace, one kind, or named IDs of that kind. */
export type Selection =
  | { readonly kind?: undefined; readonly ids?: undefined }
  | { readonly kind: SyncKind; readonly ids: readonly string[] };

/** The named items, or undefined when the selection covers all items of its scope. */
export function namedItems({ kind, ids }: Selection): Target[] | undefined {
  if (!kind || !ids.length) return;
  for (const id of ids) checkTarget(kind, id);
  return ids.map((id) => ({ kind, id }));
}

/** An item with a file, a lock entry or both. The path is set when it has a file. */
interface SelectedItem extends Target {
  readonly path: string | undefined;
}

/** Files and locked items of the whole workspace, or of one kind. */
export async function workspaceItems(
  root: string,
  stored: SyncLock | undefined,
  kinds: readonly SyncKind[] = syncKinds
): Promise<SelectedItem[]> {
  const items = await scanWorkspace(root, kinds);
  if (!stored && !items.length) throw notAWorkspace();
  const present = new Set(items.map(({ kind, id }) => `${kind}:${id}`));
  const missing = kinds.flatMap((kind) =>
    Object.keys(stored?.[kind] ?? {})
      .filter((id) => !present.has(`${kind}:${id}`))
      .map((id) => ({ kind, id, path: undefined }))
  );
  return [...items, ...missing];
}

/** Named items are looked up on their own, so other files cannot get in the way. */
export async function selectedItems(
  { root, stored }: Workspace,
  selection: Selection
): Promise<SelectedItem[]> {
  const named = namedItems(selection);
  if (!named) return workspaceItems(root, stored, selection.kind && [selection.kind]);
  return Promise.all(
    named.map(async ({ kind, id }) => {
      const { file, stat } = await watchItem(root, kind, id);
      if (!stat && !stored) throw notAWorkspace();
      if (!stat && !stored?.[kind]?.[id])
        throw new NotFoundError(`No workspace item ${kind} "${id}"`);
      return { kind, id, path: stat && file };
    })
  );
}
