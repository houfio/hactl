import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ResourceEnv } from '../apply/types.ts';
import { ConfigError, ConflictError, HactlError, NotFoundError } from '../core/errors.ts';
import { errorMessage, mapWithLimit } from '../core/util.ts';
import { withHa } from '../ha/http.ts';
import { syncKind, syncKinds, type SyncKind } from '../kinds/index.ts';
import type { GetEnv } from '../kinds/kind.ts';
import { resolveActiveContext } from '../local/active.ts';
import { itemReader, type ItemReader } from './ahead.ts';
import { checkAll } from './batch.ts';
import { changesOf, renamed, type Changes } from './changes.ts';
import { removeLocal, watchItem, withWorkspace, type Workspace } from './guard.ts';
import { notAWorkspace, type SyncLock, lockEntryOf, lockHashOf, locate } from './lock.ts';
import { headerText, pulledText, refreshHeader } from './serialization.ts';
import { checkTarget, itemPath, inspectPath, localHash, type Target } from './workspace.ts';

type Row = Target &
  Changes & {
    /** What happens to the workspace; `noop` is left out of the output. */
    operation: 'create' | 'update' | 'delete' | 'rename' | 'lock' | 'skip' | 'noop';
    newId?: string;
    occupied?: true;
  };

async function install(
  root: string,
  path: string,
  text: string,
  check: () => Promise<void>,
  mode?: number
) {
  const temp = join(root, `.hactl-pull-${randomUUID()}`);
  await check();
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

/** One pass over the targets. Planning changes only its own `lock` and `removed`. */
interface Pass {
  readonly env: GetEnv;
  readonly readItem: ItemReader;
  /** Local items by path as they were before HA was read, so later edits are never overwritten. */
  readonly files: Map<string, Awaited<ReturnType<typeof watchItem>>>;
  readonly workspace: Workspace;
  readonly lock: SyncLock;
  /** Paths whose item left them, which a later rename can take. */
  readonly removed: Set<string>;
  readonly dryRun: boolean;
  readonly force: boolean;
  /** The user named the items, so one that cannot be pulled is refused instead of skipped. */
  readonly targeted: boolean;
}

async function pullItem(pass: Pass, target: Target): Promise<Row> {
  const { env, readItem, files, workspace, lock, removed, dryRun, force, targeted } = pass;
  const { kind: name, id } = target;
  const { root } = workspace;
  const kind = syncKind(name);
  const locked = lock[name]?.[id];
  const { label, file, stat, check: unchanged } = files.get(itemPath(name, id))!;
  const check = async () => {
    await workspace.check();
    await unchanged();
  };
  const at = await locate(env, kind, id, locked?.id, readItem);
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
  // A document that cannot be read is an edit, never a missing file.
  const content = stat && (local ?? 'invalid');
  const moved = at.id !== id;
  const changes =
    moved && locked
      ? renamed(locked.hash, content, at.id)
      : changesOf(locked?.hash, live.absent ? undefined : lockHashOf(kind, live), content);
  const skip = (reason: 'occupied' | 'local_edits'): Row => {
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
    return {
      ...target,
      operation: 'skip',
      ...changes,
      ...(reason === 'occupied' && { occupied: true as const })
    };
  };
  // Bringing a file back would undo a deletion that is still to be pushed.
  if (changes.local === 'deleted' && !live.absent && !targeted && !force)
    return skip('local_edits');
  if (live.absent) {
    if (edited && !force) return skip('local_edits');
    if (!dryRun) {
      await check();
      if (stat) await removeLocal(root, file);
    }
    delete lock[name]?.[id];
    removed.add(file);
    return { ...target, operation: stat ? 'delete' : 'lock', ...changes };
  }
  if (live.readOnly !== undefined)
    throw new ConflictError(`${name} "${id}" is ${live.readOnly} and cannot be synced`);
  const entry = lockEntryOf(kind, live);
  let operation: Row['operation'] = 'noop';
  if (moved) {
    checkTarget(name, at.id);
    const dest = join(root, itemPath(name, at.id));
    if (lock[name]?.[at.id] || (!removed.has(dest) && (await inspectPath(dest))))
      return skip('occupied');
    if (edited && !force) return skip('local_edits');
    if (!dryRun) {
      try {
        await install(root, dest, pulledText(kind, live, env.active.secrets), check);
        await check();
        if (stat) await rm(file);
        // The new ID can be a target of its own.
        files.set(itemPath(name, at.id), await watchItem(root, name, at.id));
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
    return { ...target, operation: 'rename', ...changes, newId: at.id };
  }
  if (local === entry.hash && stat) {
    if ('header' in kind.sync) {
      const updated = refreshHeader(
        await readFile(file, 'utf8'),
        headerText(kind, live),
        env.active.secrets
      );
      if (updated !== undefined) {
        operation = 'update';
        if (!dryRun) await install(root, file, updated, check, stat.mode);
      }
    }
    if (operation === 'noop' && (locked?.hash !== entry.hash || locked.id !== entry.id))
      operation = 'lock';
  } else {
    if (edited && !force) return skip('local_edits');
    operation = stat ? 'update' : 'create';
    if (!dryRun) {
      if (kind.sync.pull) await kind.sync.pull(env, file, id, entry.hash, check);
      else await install(root, file, pulledText(kind, live, env.active.secrets), check, stat?.mode);
    }
  }
  if (operation === 'lock' && !dryRun) await check();
  (lock[name] ??= {})[id] = entry;
  return { ...target, operation, ...changes };
}

async function writeItem(pass: Pass, target: Target) {
  let result: Row | undefined;
  try {
    result = await pullItem(pass, target);
    if (result.operation !== 'noop' && result.operation !== 'skip')
      await pass.workspace.save(pass.lock);
    return result;
  } catch (error) {
    // Both already say which file or item they are about.
    if (error instanceof ConflictError || error instanceof NotFoundError) throw error;
    const path = itemPath(target.kind, target.id);
    if (error instanceof HactlError && !result) {
      error.message += ` (pulling ${path})`;
      throw error;
    }
    const destination =
      result?.newId === undefined ? '' : ` to ${itemPath(target.kind, result.newId)}`;
    throw new ConfigError(
      `sync pull failed at ${path}${destination}: ${errorMessage(error)}`,
      'Inspect the workspace and lock with hactl sync status before retrying.'
    );
  }
}

const copyLock = (lock: SyncLock): SyncLock =>
  Object.fromEntries(
    Object.entries(lock).map(([kind, ids]) => [kind, Object.assign(Object.create(null), ids)])
  );

const needed = ({ operation }: Row) => operation !== 'noop';

/** Pulls the named items, or refreshes every tracked one, optionally of one kind. */
export async function syncPull(
  context: ResourceEnv,
  name: SyncKind | undefined,
  ids: readonly string[],
  force: boolean,
  dryRun = false
) {
  const wanted = name && ids.length ? ids.map((id) => ({ kind: name, id })) : undefined;
  for (const { kind, id } of wanted ?? []) checkTarget(kind, id);
  const targeted = wanted !== undefined;
  return withWorkspace(
    context.cwd,
    { readOnly: dryRun, targetedPull: targeted },
    async (workspace) => {
      if (!targeted && !workspace.stored) throw notAWorkspace();
      const lock = workspace.stored ?? {};
      const targets =
        wanted ??
        (name ? [name] : syncKinds).flatMap((kind) =>
          Object.keys(lock[kind] ?? {}).map((id) => ({ kind, id }))
        );
      if (name && !targets.length)
        throw new NotFoundError(
          `No tracked ${name} to refresh`,
          `Start tracking with \`hactl sync pull ${name} <id>\`. Find IDs with \`hactl sync status ${name} --unmanaged\`.`
        );
      const active = await resolveActiveContext(
        context,
        'read',
        targets.some((t) => syncKind(t.kind).write.usesSsh) ? 'both' : 'api'
      );
      return withHa(
        context,
        async ({ session, read }) => {
          const env = { context, active, session, read };
          const watched = await mapWithLimit(targets, 8, ({ kind, id }) =>
            watchItem(workspace.root, kind, id)
          );
          const files = new Map(watched.map((item) => [item.label, item]));
          // Pull changes nothing in HA, so both passes can share one snapshot.
          const readItem = itemReader(env, targets);
          const base = { env, readItem, files, workspace, force, targeted };
          // One item is refused before its own write; a refresh skips what it cannot pull.
          if (dryRun || (targeted && targets.length > 1)) {
            const plan: Pass = {
              ...base,
              lock: copyLock(lock),
              removed: new Set(),
              dryRun: true
            };
            const planned = await checkAll(targets, (target) => pullItem(plan, target));
            if (dryRun) return planned.filter(needed);
          }
          const pass: Pass = {
            ...base,
            lock,
            removed: new Set(),
            dryRun: false
          };
          const results: Row[] = [];
          // eslint-disable-next-line no-await-in-loop -- Checkpoint each item before the next.
          for (const target of targets) results.push(await writeItem(pass, target));
          return results.filter(needed);
        },
        active
      );
    }
  );
}
