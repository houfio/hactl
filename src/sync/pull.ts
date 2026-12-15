import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ResourceEnv } from '../apply/types.ts';
import { ConfigError, ConflictError, HactlError, NotFoundError } from '../core/errors.ts';
import { errorMessage } from '../core/util.ts';
import { withHa, type Ha } from '../ha/http.ts';
import { requireSshTarget } from '../ha/ssh.ts';
import { syncKind, syncKinds, type SyncKind } from '../kinds/index.ts';
import type { GetEnv } from '../kinds/kind.ts';
import { resolveActiveContext } from '../local/active.ts';
import { inspectPath, removeLocal, watchPath, withWorkspace, type Workspace } from './guard.ts';
import { notAWorkspace, type SyncLock, lockEntryOf, locate } from './lock.ts';
import { headerText, pulledText, refreshHeader } from './serialization.ts';
import { checkTarget, itemPath, inspectFolder, localHash } from './workspace.ts';

type Target = { kind: SyncKind; id: string };
type Preview = Target &
  (
    | { action: 'create' | 'replace' | 'remove' | 'header' | 'lock' | 'noop' }
    | { action: 'rename'; newId: string }
    | { action: 'skip'; reason: 'occupied' | 'local_edits' }
  );

async function install(
  root: string,
  path: string,
  text: string,
  check: () => Promise<void>,
  mode?: number
) {
  const temp = join(root, `.hactl-pull-${randomUUID()}`);
  await writeFile(temp, text, { flag: 'wx', mode: mode ?? 0o600 });
  try {
    await check();
    await mkdir(dirname(path), { recursive: true });
    if (mode === undefined) await link(temp, path);
    else await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

async function pullItem(
  env: GetEnv,
  workspace: Workspace,
  lock: SyncLock,
  target: Target,
  force: boolean,
  dryRun: boolean,
  targeted: boolean,
  removed: Set<string>
): Promise<Preview> {
  const { kind: name, id } = target;
  const { root } = workspace;
  const kind = syncKind(name);
  const locked = lock[name]?.[id];
  const label = itemPath(name, id);
  const file = join(root, label);
  await inspectFolder(root, kind);
  const unchanged = await watchPath(file);
  const check = async () => {
    await workspace.check();
    await inspectFolder(root, kind);
    await unchanged();
  };
  const stat = await inspectPath(file);
  if (stat && stat.isDirectory() !== (kind.write.input.type === 'dir'))
    throw new ConfigError(`Unexpected file type: ${label}`);
  const at = await locate(env, kind, id, locked?.id);
  const live = at.live;
  if (live.absent && targeted)
    throw new NotFoundError(`${name} "${id}" does not exist`, kind.sync.notFoundHint);
  let local: string | undefined;
  if (stat) {
    try {
      local = await localHash({ ...target, path: file });
    } catch (error) {
      if (!(error instanceof ConfigError) || kind.sync.pull) throw error;
      // An invalid mapping cannot prove equality. Never treat it as missing.
      if (force) throw error;
    }
  }
  const edited = stat !== undefined && (local === undefined || local !== locked?.hash);
  const skip = (reason: 'occupied' | 'local_edits'): Preview => {
    if (targeted) {
      const description =
        at.id === id
          ? `"${label}"`
          : `${name} "${id}" was renamed to "${at.id}" in Home Assistant, but "${label}"`;
      if (reason === 'occupied')
        throw new ConflictError(
          `${description} cannot move: "${itemPath(name, at.id)}" is taken`,
          'Inspect the destination file and its lock entry. Resolve the name collision before retrying.'
        );
      throw new ConflictError(
        `${description} has local edits`,
        'Move the edited item outside the workspace and retry. Use --force only to discard local edits.'
      );
    }
    return { ...target, action: 'skip', reason };
  };
  if (live.absent) {
    if (edited && !force) return skip('local_edits');
    if (!dryRun) {
      await check();
      if (stat) await removeLocal(root, file);
    }
    delete lock[name]?.[id];
    removed.add(file);
    return { ...target, action: stat ? 'remove' : 'lock' };
  }
  if (live.readOnly !== undefined)
    throw new ConflictError(`${name} "${id}" is ${live.readOnly} and cannot be synced`);
  const entry = lockEntryOf(kind, live);
  let action: Preview['action'] = 'noop';
  if (at.id !== id) {
    checkTarget(name, at.id);
    const dest = join(root, itemPath(name, at.id));
    if (lock[name]?.[at.id] || (!removed.has(dest) && (await inspectPath(dest))))
      return skip('occupied');
    if (edited && !force) return skip('local_edits');
    if (!dryRun) {
      try {
        await install(root, dest, pulledText(kind, live, env.active.token), check);
        await check();
        if (stat) await rm(file);
      } catch (error) {
        throw new ConflictError(
          `Cannot move "${label}" to "${itemPath(name, at.id)}": ${errorMessage(error)}`,
          'Inspect both paths and the lock entry. Preserve edits and resolve the destination before retrying.'
        );
      }
    }
    removed.add(file);
    delete lock[name]?.[id];
    (lock[name] ??= {})[at.id] = entry;
    return { ...target, action: 'rename', newId: at.id };
  }
  if (local === entry.hash && stat) {
    if ('header' in kind.sync) {
      const updated = refreshHeader(
        await readFile(file, 'utf8'),
        headerText(kind, live),
        env.active.token
      );
      if (updated !== undefined) {
        action = 'header';
        if (!dryRun) await install(root, file, updated, check, stat.mode);
      }
    }
    if (action === 'noop' && (locked?.hash !== entry.hash || locked.id !== entry.id))
      action = 'lock';
  } else {
    if (edited && !force) return skip('local_edits');
    action = stat ? 'replace' : 'create';
    if (!dryRun) {
      if (kind.sync.pull) await kind.sync.pull(env, file, id, entry.hash, check);
      else await install(root, file, pulledText(kind, live, env.active.token), check, stat?.mode);
    }
  }
  if (action === 'lock' && !dryRun) await check();
  (lock[name] ??= {})[id] = entry;
  return { ...target, action };
}

export async function syncPull(
  context: ResourceEnv,
  wanted: Target | undefined,
  force: boolean,
  dryRun = false
) {
  if (wanted) checkTarget(wanted.kind, wanted.id);
  return withWorkspace(context.cwd, dryRun, async (workspace) => {
    if (!wanted && !workspace.stored) throw notAWorkspace();
    const lock = workspace.stored ?? {};
    const targets = wanted
      ? [wanted]
      : syncKinds.flatMap((kind) => Object.keys(lock[kind] ?? {}).map((id) => ({ kind, id })));
    const active = await resolveActiveContext(context);
    if (targets.some((t) => syncKind(t.kind).write.usesSsh)) requireSshTarget(active.context);
    const preview: Preview[] = [];
    const pulled: Target[] = [],
      removed: Target[] = [],
      skipped: Target[] = [],
      renamed: (Target & { from: string })[] = [];
    const removedPaths = new Set<string>();
    await withHa(
      context,
      async ({ session, read }: Ha) => {
        const env = { context, active, session, read };
        /* eslint-disable no-await-in-loop -- Project each change before deciding the next. */
        for (const target of targets) {
          let result: Preview | undefined;
          try {
            result = await pullItem(
              env,
              workspace,
              lock,
              target,
              force,
              dryRun,
              !!wanted,
              removedPaths
            );
            if (dryRun) preview.push(result);
            else if (result.action !== 'noop' && result.action !== 'skip')
              await workspace.save(lock);
          } catch (error) {
            const path = itemPath(target.kind, target.id);
            const destination =
              result?.action === 'rename' ? ` to ${itemPath(target.kind, result.newId)}` : '';
            if (error instanceof ConflictError || (error instanceof HactlError && !result)) {
              if (!wanted) error.message += ` (pulling ${path})`;
              throw error;
            }
            throw new ConfigError(
              `sync pull failed at ${path}${destination}: ${errorMessage(error)}`,
              'Inspect the workspace and lock with hactl sync status before retrying.'
            );
          }
          if (result.action === 'skip') skipped.push(target);
          else if (result.action === 'rename')
            renamed.push({ kind: target.kind, id: result.newId, from: target.id });
          else if (removedPaths.has(join(workspace.root, itemPath(target.kind, target.id))))
            removed.push(target);
          else pulled.push(target);
        }
        /* eslint-enable no-await-in-loop */
      },
      active
    );
    if (dryRun) return preview;
    if (!wanted) return { pulled, removed, renamed, skipped };
    const id = renamed[0]?.id ?? wanted.id;
    return { kind: wanted.kind, id, path: itemPath(wanted.kind, id) };
  });
}
