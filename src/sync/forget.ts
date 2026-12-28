import { ConflictError, NotFoundError } from '../core/errors.ts';
import { errorMessage } from '../core/util.ts';
import type { SyncKind } from '../kinds/index.ts';
import { checkAll } from './batch.ts';
import { localChange, type Row } from './changes.ts';
import { removeLocal, watchItem, withWorkspace } from './guard.ts';
import { notAWorkspace } from './lock.ts';
import { checkTarget, localHash } from './workspace.ts';

export async function forget(
  cwd: string,
  kind: SyncKind,
  ids: readonly string[],
  flags: { readonly force?: boolean; readonly dryRun?: boolean }
): Promise<Row<'forget'>[]> {
  for (const id of ids) checkTarget(kind, id);
  const dryRun = flags.dryRun === true;
  return withWorkspace(cwd, { readOnly: dryRun }, async (workspace) => {
    const { root, stored: lock } = workspace;
    if (!lock) throw notAWorkspace();
    const entries = lock[kind] ?? {};
    const items = await checkAll(ids, async (id) => {
      const entry = entries[id];
      if (!entry) throw new NotFoundError(`${kind} "${id}" is not tracked`);
      const item = await watchItem(root, kind, id);
      const hash = item.stat && (await localHash({ kind, id, path: item.file }));
      const changes = localChange(entry, hash);
      if (changes.local === 'modified' && !flags.force)
        throw new ConflictError(
          `"${item.label}" has local edits`,
          'Move the item outside managed folders and retry, or use --force to discard edits.'
        );
      return { id, item, changes };
    });
    if (!dryRun) {
      for (const { id, item } of items) {
        /* eslint-disable no-await-in-loop -- Finish each item before starting the next. */
        await item.check();
        delete entries[id];
        // An interrupted forget must never turn into a pending HA deletion.
        await workspace.save(lock);
        try {
          await workspace.check();
          await item.check();
          if (item.stat) await removeLocal(root, item.file);
        } catch (error) {
          throw new ConflictError(
            `Unlocked "${item.label}" but cleanup failed: ${errorMessage(error)}`,
            'Inspect and move remaining files outside managed folders before pushing.'
          );
        }
        /* eslint-enable no-await-in-loop */
      }
    }
    return items.map(({ id, changes }) =>
      Object.assign({ kind, id, operation: 'forget' as const }, changes)
    );
  });
}
