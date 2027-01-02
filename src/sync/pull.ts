import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ResourceEnv } from '../apply/types.ts';
import { ConfigError, ConflictError, HactlError, NotFoundError } from '../core/errors.ts';
import { errorMessage, mapWithLimit } from '../core/util.ts';
import { withHa } from '../ha/http.ts';
import { syncKind, syncKinds } from '../kinds/index.ts';
import type { GetEnv } from '../kinds/kind.ts';
import { nameProjectContext } from '../local/settings.ts';
import { itemReader, type ItemReader } from './ahead.ts';
import { checkAll } from './batch.ts';
import { compare, type Row } from './changes.ts';
import { workspaceContext } from './context.ts';
import { removeLocal, watchItem, withWorkspace, type Workspace } from './guard.ts';
import { notAWorkspace, type SyncLock, lockEntryOf } from './lock.ts';
import { namedItems, type Selection } from './selection.ts';
import { headerText, pulledText, refreshHeader } from './serialization.ts';
import { checkTarget, itemPath, inspectPath, localHash, type Target } from './workspace.ts';

/** `operation` is what happens to the workspace; `noop` is left out of the output. */
type PullRow = Row<'create' | 'update' | 'delete' | 'rename' | 'lock' | 'skip' | 'noop'> & {
  /** Another item already has the file or lock entry of the new ID. */
  readonly occupied?: true;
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
  /** Ties a new workspace to the context it is pulled from. */
  readonly nameContext: () => Promise<void>;
  /** The user named the items, so one that cannot be pulled is refused instead of skipped. */
  readonly targeted: boolean;
}

async function pullItem(pass: Pass, target: Target): Promise<PullRow> {
  const { env, readItem, files, workspace, lock, removed, dryRun, force, targeted } = pass;
  const { kind: name, id } = target;
  const { root } = workspace;
  const kind = syncKind(name);
  const locked = lock[name]?.[id];
  const { label, file: path, stat, check: unchanged } = files.get(itemPath(name, id))!;
  const check = async () => {
    await workspace.check();
    await unchanged();
  };
  let file: string | undefined;
  if (stat) {
    try {
      file = await localHash({ ...target, path });
    } catch (error) {
      if (!(error instanceof ConfigError) || kind.sync.pull) throw error;
      // An invalid document cannot prove equality. Never treat it as missing.
      if (force) throw error;
      file = 'invalid';
    }
  }
  const { live, changes } = await compare(env, target, locked, file, readItem);
  if (live.absent && targeted)
    throw new NotFoundError(`${name} "${id}" does not exist`, kind.sync.notFoundHint);
  const { newId = id } = changes;
  const row = (operation: PullRow['operation']): PullRow => ({ ...target, operation, ...changes });
  const described =
    newId === id
      ? `"${label}"`
      : `${name} "${id}" was renamed to "${newId}" in Home Assistant, but "${label}"`;
  const keepsEdits = () => {
    if (targeted)
      throw new ConflictError(
        `${described} has local edits`,
        'Move the edited item outside the workspace and retry. Use --force only to discard local edits.'
      );
    return row('skip');
  };
  const edited = !changes.same && (changes.local === 'modified' || changes.local === 'added');
  // Bringing a file back would undo a deletion that is still to be pushed.
  if (changes.local === 'deleted' && !live.absent && !targeted && !force) return row('skip');
  if (live.absent) {
    if (edited && !force) return keepsEdits();
    if (!dryRun) {
      await check();
      if (stat) await removeLocal(root, path);
    }
    delete lock[name]?.[id];
    removed.add(path);
    return row(stat ? 'delete' : 'lock');
  }
  if (live.readOnly !== undefined)
    throw new ConflictError(`${name} "${id}" is ${live.readOnly} and cannot be synced`);
  const entry = lockEntryOf(kind, live);
  if (newId !== id) {
    checkTarget(name, newId);
    const destination = itemPath(name, newId);
    const dest = join(root, destination);
    if (lock[name]?.[newId] || (!removed.has(dest) && (await inspectPath(dest)))) {
      if (targeted)
        throw new ConflictError(
          `${described} cannot move: "${destination}" is taken`,
          'Inspect the destination file and its lock entry. Resolve the name collision before retrying.'
        );
      return { ...row('skip'), occupied: true };
    }
    if (edited && !force) return keepsEdits();
    if (!dryRun) {
      try {
        await install(root, dest, pulledText(kind, live, env.active.secrets), check);
        await check();
        if (stat) await rm(path);
        // The new ID can be a target of its own.
        files.set(destination, await watchItem(root, name, newId));
      } catch (error) {
        throw new ConflictError(
          `Cannot move "${label}" to "${destination}": ${errorMessage(error)}`,
          'Inspect both paths and the lock entry. Preserve edits and resolve the destination before retrying.'
        );
      }
    }
    removed.add(path);
    delete lock[name]?.[id];
    (lock[name] ??= {})[newId] = entry;
    return row('rename');
  }
  let operation: PullRow['operation'] = 'noop';
  if (stat && file === entry.hash) {
    if ('header' in kind.sync) {
      const updated = refreshHeader(
        await readFile(path, 'utf8'),
        headerText(kind, live),
        env.active.secrets
      );
      if (updated !== undefined) {
        operation = 'update';
        if (!dryRun) await install(root, path, updated, check, stat.mode);
      }
    }
    if (operation === 'noop' && (locked?.hash !== entry.hash || locked.id !== entry.id))
      operation = 'lock';
  } else {
    if (edited && !force) return keepsEdits();
    operation = stat ? 'update' : 'create';
    if (!dryRun) {
      if (kind.sync.pull) await kind.sync.pull(env, path, id, entry.hash, check);
      else await install(root, path, pulledText(kind, live, env.active.secrets), check, stat?.mode);
    }
  }
  if (operation === 'lock' && !dryRun) await check();
  (lock[name] ??= {})[id] = entry;
  return row(operation);
}

async function writeItem(pass: Pass, target: Target) {
  let result: PullRow | undefined;
  try {
    result = await pullItem(pass, target);
    if (result.operation !== 'noop' && result.operation !== 'skip') {
      // Before the lock exists, so a workspace never has one without naming its context.
      await pass.nameContext();
      await pass.workspace.save(pass.lock);
    }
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

const needed = ({ operation }: PullRow) => operation !== 'noop';

/** Pulls the named items, or refreshes every tracked one, optionally of one kind. */
export async function syncPull(
  context: ResourceEnv,
  selection: Selection,
  { force = false, dryRun = false }: { readonly force?: boolean; readonly dryRun?: boolean } = {}
) {
  const { kind: only } = selection;
  const named = namedItems(selection);
  const targeted = named !== undefined;
  return withWorkspace(
    context.cwd,
    { readOnly: dryRun, targetedPull: targeted },
    async (workspace) => {
      if (!targeted && !workspace.stored) throw notAWorkspace();
      const lock = workspace.stored ?? {};
      const targets =
        named ??
        (only ? [only] : syncKinds).flatMap((kind) =>
          Object.keys(lock[kind] ?? {}).map((id) => ({ kind, id }))
        );
      if (only && !targets.length)
        throw new NotFoundError(
          `No tracked ${only} to refresh`,
          `Start tracking with \`hactl sync pull ${only} <id>\`. Find IDs with \`hactl sync status ${only} --unmanaged\`.`
        );
      const active = await workspaceContext(
        context,
        workspace,
        'read',
        targets.some((t) => syncKind(t.kind).write.usesSsh) ? 'both' : 'api',
        true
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
          const nameContext = async () => {
            if (!workspace.stored)
              await nameProjectContext(context.cwd, workspace.root, active.context.name);
          };
          const base = { env, readItem, files, workspace, force, targeted, nameContext };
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
          const results: PullRow[] = [];
          // eslint-disable-next-line no-await-in-loop -- Checkpoint each item before the next.
          for (const target of targets) results.push(await writeItem(pass, target));
          return results.filter(needed);
        },
        active
      );
    }
  );
}
