import { type ConfigError, ConflictError } from '../core/errors.ts';
import { watchItem, type Workspace } from './guard.ts';
import type { Candidate } from './plan.ts';
import { selectedItems, type Selection } from './selection.ts';
import { localHash, readSyncInput, InvalidInput, type Target } from './workspace.ts';

/** One operation per selected item. */
export async function candidates(
  workspace: Workspace,
  selection: Selection,
  invalid?: (item: Target, error: ConfigError) => void
) {
  const { root } = workspace;
  const items = await selectedItems(workspace, selection);
  const ops: Candidate[] = [];
  const snapshots = new Map<Candidate, () => Promise<void>>();
  /* eslint-disable no-await-in-loop -- Snapshot each file before parsing it in inventory order. */
  for (const { kind, id, path } of items) {
    const { stat, file, check } = await watchItem(root, kind, id);
    if (!path !== !stat) throw new ConflictError(`${kind} "${id}" changed during workspace scan`);
    let op: Candidate;
    if (!stat) op = { kind, id, type: 'missing' };
    else {
      try {
        const item = { kind, id, path: file };
        // An unusable document cannot equal the last synced one; planning reports what is wrong.
        const hash = () => localHash(item).catch(() => 'invalid');
        op = { kind, id, type: 'file', input: await readSyncInput(item), hash };
      } catch (error) {
        if (!invalid || !(error instanceof InvalidInput)) throw error;
        invalid({ kind, id }, error);
        continue;
      }
    }
    ops.push(op);
    snapshots.set(op, check);
  }
  /* eslint-enable no-await-in-loop */
  async function checkLocal(op: Candidate) {
    await workspace.check();
    const check = snapshots.get(op);
    if (!check) throw new Error('Missing workspace snapshot');
    await check();
  }
  return { ops, checkLocal };
}
