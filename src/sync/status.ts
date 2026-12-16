import { join } from 'node:path';
import type { ResourceEnv } from '../apply/types.ts';
import { ConfigError, ConflictError, NotFoundError } from '../core/errors.ts';
import { withHa } from '../ha/http.ts';
import { requireSshTarget } from '../ha/ssh.ts';
import { syncKind, syncKinds, type SyncKind } from '../kinds/index.ts';
import { resolveActiveContext } from '../local/active.ts';
import { inspectPath, removeLocal, watchPath, withWorkspace } from './guard.ts';
import { lockHashOf, locate, notAWorkspace, workspaceItems } from './lock.ts';
import { checkTarget, inspectFolder, itemPath, localHash } from './workspace.ts';

export function classify(
  base: string | undefined,
  local: string | undefined,
  remote: string | undefined
) {
  if (base === undefined) {
    if (remote === undefined) return 'local_added';
    return local === remote ? 'untracked_match' : 'takeover';
  }
  if (local === remote) {
    if (local === undefined) return 'converged_deleted';
    return local === base ? 'clean' : 'converged';
  }
  if (local === base) return remote === undefined ? 'remote_deleted' : 'remote_modified';
  if (remote === base) return local === undefined ? 'local_deleted' : 'local_modified';
  return 'conflict';
}

export async function syncStatus(context: ResourceEnv, name?: SyncKind, id?: string, all = false) {
  if (name && id !== undefined) checkTarget(name, id);
  return withWorkspace(context.cwd, true, async ({ root, stored }) => {
    const items = await workspaceItems(root, stored);
    const selected = items.filter(
      (item) => (!name || name === item.kind) && (id === undefined || id === item.id)
    );
    if (!selected.length) {
      if (id !== undefined) throw new NotFoundError(`No workspace item ${name} "${id}"`);
      return [];
    }
    selected.sort(
      (a, b) =>
        syncKinds.indexOf(a.kind) - syncKinds.indexOf(b.kind) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );
    const inputs: { kind: SyncKind; id: string; local: string | undefined }[] = [];
    for (const item of selected) {
      const local =
        // eslint-disable-next-line no-await-in-loop -- Validate local inputs in output order before connecting.
        item.path === undefined ? undefined : await localHash({ ...item, path: item.path });
      inputs.push({ kind: item.kind, id: item.id, local });
    }
    const active = await resolveActiveContext(context);
    if (selected.some((item) => syncKind(item.kind).write.usesSsh))
      requireSshTarget(active.context);
    return withHa(
      context,
      async ({ session }) => {
        const rows = [];
        /* eslint-disable no-await-in-loop -- Fail deterministically and bound HA requests. */
        for (const { kind, id: key, local } of inputs) {
          const target = syncKind(kind);
          const locked = stored?.[kind]?.[key];
          const at = await locate({ context, active, session }, target, key, locked?.id);
          if (at.id !== key) {
            checkTarget(kind, at.id);
            const occupied =
              stored?.[kind]?.[at.id] !== undefined ||
              !!(await inspectPath(join(root, itemPath(kind, at.id))));
            rows.push({
              kind,
              id: key,
              status: 'remote_renamed',
              newId: at.id,
              local:
                local === undefined ? 'missing' : local === locked?.hash ? 'unchanged' : 'modified',
              occupied
            });
            continue;
          }
          if (!at.live.absent && at.live.readOnly)
            throw new ConflictError(`${kind} "${key}" is ${at.live.readOnly}`);
          const status = classify(
            locked?.hash,
            local,
            at.live.absent ? undefined : lockHashOf(target, at.live)
          );
          if (status !== 'clean' || all) rows.push({ kind, id: key, status });
        }
        /* eslint-enable no-await-in-loop */
        return rows;
      },
      active
    );
  });
}

export async function forget(
  root: string,
  kind: SyncKind,
  id: string,
  flags: { force?: boolean; dryRun?: boolean }
) {
  checkTarget(kind, id);
  const dryRun = flags.dryRun === true;
  return withWorkspace(root, dryRun, async (workspace) => {
    const lock = workspace.stored;
    if (!lock) throw notAWorkspace();
    const entries = lock[kind];
    const entry = entries?.[id];
    if (!entries || !entry) throw new NotFoundError(`${kind} "${id}" is not tracked`);
    const target = syncKind(kind);
    await inspectFolder(root, target);
    const path = itemPath(kind, id);
    const file = join(root, path);
    const check = await watchPath(file);
    const stat = await inspectPath(file);
    if (stat) {
      if (stat.isDirectory() !== (target.write.input.type === 'dir'))
        throw new ConfigError(`Unexpected file type: ${path}`);
      const hash = await localHash({ kind, id, path: file });
      if (hash !== entry.hash && !flags.force)
        throw new ConflictError(
          `"${path}" has local edits`,
          'Move the item outside managed folders and retry, or use --force to discard edits.'
        );
    }
    if (!dryRun) {
      await check();
      delete entries[id];
      // An interrupted forget must never turn into a pending HA deletion.
      await workspace.save(lock);
      try {
        await workspace.check();
        await inspectFolder(root, target);
        await check();
        if (stat) await removeLocal(root, file);
      } catch (error) {
        throw new ConflictError(
          `Unlocked "${path}" but cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
          'Inspect and move remaining files outside managed folders before pushing.'
        );
      }
    }
    return { kind, id, path, removeLocal: !!stat, dryRun };
  });
}
