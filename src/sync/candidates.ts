import { type ConfigError, ConflictError, NotFoundError } from '../core/errors.ts';
import type { SyncKind } from '../kinds/index.ts';
import { watchItem, type Workspace } from './guard.ts';
import { workspaceItems } from './lock.ts';
import type { Candidate } from './plan.ts';
import { checkTarget, localHash, readSyncInput, InvalidInput, type Target } from './workspace.ts';

/** One operation per selected item: the whole workspace, one kind, or the given IDs of a kind. */
export async function candidates(
  workspace: Workspace,
  kindOnly?: SyncKind,
  ids: readonly string[] = [],
  invalid?: (item: Target, error: ConfigError) => void
) {
  const { root, stored } = workspace;
  const named = kindOnly ? ids.map((id) => ({ kind: kindOnly, id })) : [];
  for (const { kind, id } of named) checkTarget(kind, id);
  const items = named.length ? named : await workspaceItems(root, stored, kindOnly);
  const ops: Candidate[] = [];
  const snapshots = new Map<Candidate, () => Promise<void>>();
  /* eslint-disable no-await-in-loop -- Snapshot each file before parsing it in inventory order. */
  for (const entry of items) {
    const { kind, id } = entry;
    const { stat, file, check } = await watchItem(root, kind, id);
    if ('path' in entry && !!entry.path !== !!stat)
      throw new ConflictError(`${kind} "${id}" changed during workspace scan`);
    if (!stat && !stored?.[kind]?.[id])
      throw new NotFoundError(`No workspace item ${kind} "${id}"`);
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
