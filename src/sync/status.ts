import { join } from 'node:path';
import type { ResourceEnv } from '../apply/types.ts';
import { ConflictError, NotFoundError } from '../core/errors.ts';
import { compact, mapWithLimit } from '../core/util.ts';
import { withHa } from '../ha/http.ts';
import { syncKind, syncKinds, type SyncKind } from '../kinds/index.ts';
import { resolveActiveContext } from '../local/active.ts';
import { itemReader } from './ahead.ts';
import { checkAll } from './batch.ts';
import { changesOf, renamed } from './changes.ts';
import { removeLocal, watchItem, withWorkspace, type Workspace } from './guard.ts';
import { liveHashOf, locate, notAWorkspace, workspaceItems } from './lock.ts';
import {
  checkTarget,
  inspectPath,
  itemPath,
  localHash,
  scanWorkspace,
  validId
} from './workspace.ts';

async function unmanagedItems(
  context: ResourceEnv,
  { root, stored }: Workspace,
  name: SyncKind | undefined,
  all: boolean
) {
  const files = await scanWorkspace(root);
  const selected = name ? [name] : syncKinds.filter((k) => !syncKind(k).write.usesSsh);
  const active = await resolveActiveContext(
    context,
    'read',
    name && syncKind(name).write.usesSsh ? 'both' : 'api'
  );
  return withHa(
    context,
    async (ha) => {
      const rows = [];
      for (const kind of selected) {
        const target = syncKind(kind);
        const locked = stored?.[kind] ?? {};
        const known = new Set([
          ...Object.keys(locked),
          ...files.filter((f) => f.kind === kind).map((f) => f.id)
        ]);
        const tracked = new Set(Object.values(locked).map((entry) => entry.id));
        // eslint-disable-next-line no-await-in-loop -- Limit reads across inventories as well as within each one.
        const candidates = await target.sync.inventory({ ...ha, context });
        const pending = candidates.filter(
          ({ id, stableId, fields }) =>
            (all || fields?.length !== 0) &&
            validId(target, id) &&
            !known.has(id) &&
            (!stableId || !tracked.has(stableId))
        );
        // eslint-disable-next-line no-await-in-loop -- Do not open every inventory at once.
        const checked = await mapWithLimit(pending, 8, async (item) =>
          item.verify && !(await item.verify()) ? undefined : item
        );
        const found = new Map(checked.flatMap((item) => (item ? [[item.id, item.fields]] : [])));
        for (const id of [...found.keys()].sort()) {
          const fields = found.get(id);
          rows.push({ kind, id, remote: 'added', ...(fields && { fields }) });
        }
      }
      return rows;
    },
    active
  );
}

export async function syncStatus(
  context: ResourceEnv,
  name?: SyncKind,
  ids: readonly string[] = [],
  all = false,
  unmanaged = false
) {
  if (name) for (const id of ids) checkTarget(name, id);
  return withWorkspace(context.cwd, { readOnly: true }, async (workspace) => {
    if (unmanaged) return unmanagedItems(context, workspace, name, all);
    const { root, stored } = workspace;
    const items = await workspaceItems(root, stored, name);
    for (const id of ids)
      if (!items.some((item) => item.id === id))
        throw new NotFoundError(`No workspace item ${name} "${id}"`);
    const selected = ids.length ? items.filter((item) => ids.includes(item.id)) : items;
    if (!selected.length) return [];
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
    const active = await resolveActiveContext(
      context,
      'read',
      name && syncKind(name).write.usesSsh ? 'both' : 'api'
    );
    const unchecked = ({ kind }: { kind: SyncKind }) =>
      !active.context.ssh && syncKind(kind).write.usesSsh;
    return withHa(
      context,
      async ({ session, read }) => {
        const env = { context, active, session, read };
        const readItem = itemReader(
          env,
          inputs.filter((item) => !unchecked(item))
        );
        const rows = [];
        /* eslint-disable no-await-in-loop -- Fail deterministically and bound HA requests. */
        for (const { kind, id: key, local } of inputs) {
          if (unchecked({ kind })) {
            const base = stored?.[kind]?.[key]?.hash;
            const { local: change } = changesOf(base, base, local);
            rows.push({
              kind,
              id: key,
              ...(change && { local: change }),
              remote: 'unknown',
              reason: 'ssh_not_configured'
            });
            continue;
          }
          const target = syncKind(kind);
          const locked = stored?.[kind]?.[key];
          const at = await locate(env, target, key, locked?.id, readItem);
          if (at.id !== key) {
            checkTarget(kind, at.id);
            const occupied =
              stored?.[kind]?.[at.id] !== undefined ||
              !!(await inspectPath(join(root, itemPath(kind, at.id))));
            rows.push({
              kind,
              id: key,
              ...renamed(locked!.hash, local, at.id),
              ...(occupied && { occupied: true })
            });
            continue;
          }
          const changes = changesOf(locked?.hash, liveHashOf(target, at.live), local);
          if (all || changes.local || changes.remote) rows.push({ kind, id: key, ...changes });
        }
        /* eslint-enable no-await-in-loop */
        return rows;
      },
      active
    );
  });
}

export async function forget(
  cwd: string,
  kind: SyncKind,
  ids: readonly string[],
  flags: { force?: boolean; dryRun?: boolean }
) {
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
      const { local } = changesOf(entry.hash, entry.hash, hash);
      if (local === 'modified' && !flags.force) {
        throw new ConflictError(
          `"${item.label}" has local edits`,
          'Move the item outside managed folders and retry, or use --force to discard edits.'
        );
      }
      return { id, local, ...item };
    });
    if (!dryRun) {
      for (const { id, label, file, stat, check } of items) {
        /* eslint-disable no-await-in-loop -- Finish each item before starting the next. */
        await check();
        delete entries[id];
        // An interrupted forget must never turn into a pending HA deletion.
        await workspace.save(lock);
        try {
          await workspace.check();
          await check();
          if (stat) await removeLocal(root, file);
        } catch (error) {
          throw new ConflictError(
            `Unlocked "${label}" but cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
            'Inspect and move remaining files outside managed folders before pushing.'
          );
        }
        /* eslint-enable no-await-in-loop */
      }
    }
    return items.map(({ id, local }) => compact({ kind, id, operation: 'forget', local }));
  });
}
