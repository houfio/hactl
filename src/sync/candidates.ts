import { type ConfigError, ConflictError, NotFoundError } from '../core/errors.ts';
import type { SyncKind } from '../kinds/index.ts';
import { watchItem, type Workspace } from './guard.ts';
import { workspaceItems } from './lock.ts';
import type { Candidate } from './plan.ts';
import { checkTarget, readSyncInput, InvalidInput } from './workspace.ts';

export type Target = { kind: SyncKind; id: string };

export async function candidates(
  workspace: Workspace,
  target?: Target,
  invalid?: (item: Target, error: ConfigError) => void
) {
  const { root, stored } = workspace;
  if (target) checkTarget(target.kind, target.id);
  const items = target ? [target] : await workspaceItems(root, stored);
  const ops: Candidate[] = [];
  const snapshots = new Map<Candidate, () => Promise<void>>();
  /* eslint-disable no-await-in-loop -- Snapshot each file before parsing it in inventory order. */
  for (const item of items) {
    const { kind, id } = item;
    const { stat, file, check } = await watchItem(root, kind, id);
    if ('path' in item && !!item.path !== !!stat)
      throw new ConflictError(`${kind} "${id}" changed during workspace scan`);
    if (!stat && !stored?.[kind]?.[id])
      throw new NotFoundError(`No workspace item ${kind} "${id}"`);
    let op: Candidate;
    if (!stat) op = { kind, id, type: 'missing' };
    else {
      try {
        op = { kind, id, type: 'file', input: await readSyncInput({ kind, id, path: file }) };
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
