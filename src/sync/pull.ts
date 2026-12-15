import { lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseYamlMapping } from '../apply/input.ts';
import { configHash } from '../apply/store.ts';
import type { LiveRead, ResourceEnv } from '../apply/types.ts';
import { ConflictError, NotFoundError } from '../core/errors.ts';
import { withHa, type Ha } from '../ha/http.ts';
import { requireSshTarget } from '../ha/ssh.ts';
import {
  referenceRules,
  syncKind,
  syncKinds,
  type Syncable,
  type SyncKind
} from '../kinds/index.ts';
import type { GetEnv } from '../kinds/kind.ts';
import { resolveActiveContext } from '../local/active.ts';
import { isNotFound } from '../local/json-file.ts';
import { notAWorkspace, type LockEntry, readLock, writeLock, lockEntryOf, locate } from './lock.ts';
import { headerText, pulledText, refreshHeader } from './serialization.ts';
import { itemPath, inspectFolder } from './workspace.ts';

interface WorkspaceFileState {
  readonly exists: boolean;
  /** The canonical hash of the file's form; undefined when it fails to read or parse. */
  readonly hash?: string;
}

/** A file that cannot be parsed into a canonical form counts as locally edited. */
async function workspaceFileState(
  env: GetEnv,
  name: SyncKind,
  kind: Syncable,
  id: string,
  file: string,
  live: LiveRead
): Promise<WorkspaceFileState> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (exc) {
    if (isNotFound(exc)) {
      return { exists: false };
    }
    throw exc;
  }
  try {
    const input = parseYamlMapping(text, `"${itemPath(name, id)}"`);
    const filled = kind.sync.fileInput?.(input, itemPath(name, id)) ?? input;
    const { form } = await kind.write.prepare(env, id, filled, live, referenceRules);
    return { exists: true, hash: configHash(form) };
  } catch {
    return { exists: true };
  }
}

type PullResult =
  | { readonly result: 'pull'; readonly id: string; readonly entry: LockEntry }
  | { readonly result: 'rename'; readonly id: string; readonly entry: LockEntry }
  | { readonly result: 'gone'; readonly safe: boolean }
  | { readonly result: 'skip'; readonly reason: string; readonly hint?: string };

/**
 * Pulls one live item into the workspace. 'gone' reports whether removing the
 * file is safe; 'skip' carries the conflict reason a targeted pull fails with;
 * 'rename' already moved the file to the new id.
 */
async function pullItem(
  env: GetEnv,
  root: string,
  name: SyncKind,
  id: string,
  lockIds: Record<string, LockEntry> | undefined,
  force: boolean
): Promise<PullResult> {
  const kind = syncKind(name);
  const { active } = env;
  const { dir } = await inspectFolder(root, kind);
  const locked = lockIds?.[id];
  const pull = kind.sync.pull;
  if (pull !== undefined) {
    const outcome = await pull(env, join(dir, id), id, locked?.hash, force);
    if (outcome.result === 'pull') {
      return { result: 'pull', id, entry: { hash: outcome.hash } };
    }
    if (outcome.result === 'skip') {
      return { result: 'skip', reason: `"${itemPath(name, id)}" has local edits` };
    }
    return outcome;
  }
  const at = await locate(env, kind, id, locked?.id);
  const live = at.live;
  const file = join(dir, `${id}.yaml`);
  const state = await workspaceFileState(env, name, kind, id, file, live);
  if (live.absent) {
    return {
      result: 'gone',
      safe: force === true || !state.exists || state.hash === locked?.hash
    };
  }
  if (live.readOnly !== undefined) {
    throw new ConflictError(`${name} "${id}" is ${live.readOnly} and cannot be synced`);
  }
  if (at.id !== id) {
    const target = join(dir, `${at.id}.yaml`);
    const edited = state.exists && (state.hash === undefined || state.hash !== locked?.hash);
    const occupied =
      lockIds?.[at.id] !== undefined ||
      (await lstat(target).then(
        () => true,
        () => false
      ));
    if (occupied || (edited && force !== true)) {
      return {
        result: 'skip',
        reason: occupied
          ? `${name} "${id}" was renamed to "${at.id}" in Home Assistant, but "${itemPath(name, at.id)}" is taken`
          : `${name} "${id}" was renamed to "${at.id}" in Home Assistant, but "${itemPath(name, id)}" has local edits`,
        ...(occupied
          ? {
              hint: 'Inspect the destination file and its lock entry. Resolve the name collision before retrying.'
            }
          : {})
      };
    }
    await mkdir(dir, { recursive: true });
    await writeFile(target, pulledText(kind, live, active.token));
    await rm(file, { force: true });
    return { result: 'rename', id: at.id, entry: lockEntryOf(kind, live) };
  }
  const liveHash = configHash(live.form);
  if (state.exists && state.hash === liveHash) {
    if ('header' in kind.sync && kind.sync.header !== undefined) {
      await refreshHeader(file, headerText(kind, live), active.token);
    }
    return { result: 'pull', id, entry: lockEntryOf(kind, live) };
  }
  const edited =
    state.exists &&
    (state.hash === undefined || locked === undefined || state.hash !== locked.hash);
  if (edited && force !== true) {
    return { result: 'skip', reason: `"${itemPath(name, id)}" has local edits` };
  }
  await mkdir(dir, { recursive: true });
  await writeFile(file, pulledText(kind, live, active.token));
  return { result: 'pull', id, entry: lockEntryOf(kind, live) };
}

/** `sync pull <kind> <id>` pulls one item; without arguments it refreshes the whole lock. */
export async function syncPull(
  context: ResourceEnv,
  wanted: { kind: SyncKind; id: string } | undefined,
  force: boolean
) {
  const root = context.cwd;
  const stored = await readLock(root);
  if (wanted === undefined && stored === undefined) {
    throw notAWorkspace();
  }
  const lock = stored ?? {};
  const targets =
    wanted === undefined
      ? syncKinds.flatMap((k) => Object.keys(lock[k] ?? {}).map((item) => ({ kind: k, id: item })))
      : [wanted];
  if (wanted !== undefined) {
    syncKind(wanted.kind).write.checkId(wanted.id);
  }
  const active = await resolveActiveContext(context);
  if (targets.some((target) => syncKind(target.kind).write.usesSsh === true)) {
    requireSshTarget(active.context);
  }
  const pulled: { kind: SyncKind; id: string }[] = [];
  const removed: { kind: SyncKind; id: string }[] = [];
  const renamed: { kind: SyncKind; id: string; from: string }[] = [];
  const skipped: { kind: SyncKind; id: string }[] = [];
  let wantedId = wanted?.id;
  const run = async ({ session, read }: Ha): Promise<void> => {
    const env: GetEnv = { context, active, session, read };
    /* eslint-disable no-await-in-loop -- Pulls run in lock order; the first read failure stops the command. */
    for (const target of targets) {
      const outcome = await pullItem(env, root, target.kind, target.id, lock[target.kind], force);
      if (outcome.result === 'pull') {
        (lock[target.kind] ??= {})[target.id] = outcome.entry;
        pulled.push(target);
        wantedId = outcome.id;
      } else if (outcome.result === 'rename') {
        delete lock[target.kind]?.[target.id];
        (lock[target.kind] ??= {})[outcome.id] = outcome.entry;
        renamed.push({ kind: target.kind, id: outcome.id, from: target.id });
        wantedId = outcome.id;
      } else if (outcome.result === 'skip') {
        if (wanted !== undefined) {
          throw new ConflictError(
            outcome.reason,
            outcome.hint ??
              'Move the edited item outside the workspace and retry. Use --force only to discard local edits.'
          );
        }
        skipped.push(target);
      } else {
        if (wanted !== undefined) {
          throw new NotFoundError(
            `${target.kind} "${target.id}" does not exist`,
            syncKind(target.kind).sync.notFoundHint
          );
        }
        if (outcome.safe) {
          await rm(join(root, itemPath(target.kind, target.id)), {
            recursive: true,
            force: true
          });
          delete lock[target.kind]?.[target.id];
          removed.push(target);
        } else {
          skipped.push(target);
        }
      }
    }
    /* eslint-enable no-await-in-loop */
    await writeLock(root, lock);
  };
  await withHa(context, run, active);
  if (wanted === undefined) {
    return { pulled, removed, renamed, skipped };
  } else {
    const printedId = wantedId ?? wanted.id;
    return { kind: wanted.kind, id: printedId, path: itemPath(wanted.kind, printedId) };
  }
}
