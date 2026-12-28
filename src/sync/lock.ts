import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { configHash } from '../apply/store.ts';
import type { LiveRead, PresentLive } from '../apply/types.ts';
import { ConfigError } from '../core/errors.ts';
import { isSyncKind, syncKind, syncKinds, type Syncable, type SyncKind } from '../kinds/index.ts';
import type { WriteEnv } from '../kinds/kind.ts';
import { isNotFound } from '../local/json-file.ts';
import type { ItemReader } from './ahead.ts';
import { scanWorkspace, validId } from './workspace.ts';

const lockName = 'hactl-lock.json';

export const notAWorkspace = (): ConfigError =>
  new ConfigError(
    `no ${lockName} here: this directory is not a sync workspace`,
    'Run sync in the workspace, or start one with `hactl sync pull <kind> <id>`.'
  );

export interface LockEntry {
  readonly hash: string;
  /** The HA-internal id a tracked kind is pinned to (the entity registry id). */
  readonly id?: string;
}

export type SyncLock = Partial<Record<SyncKind, Record<string, LockEntry>>>;

/** Reads `hactl-lock.json`; undefined when the file does not exist. */
export async function readLock(root: string): Promise<SyncLock | undefined> {
  let raw: string;
  try {
    raw = await readFile(join(root, lockName), 'utf8');
  } catch (exc) {
    if (isNotFound(exc)) {
      return undefined;
    }
    throw exc;
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new ConfigError(`${lockName} is not valid JSON`);
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new ConfigError(`${lockName} must be an object holding "version": 1 and "items"`);
  }
  for (const key of Object.keys(data)) {
    if (key !== 'version' && key !== 'items') {
      throw new ConfigError(`${lockName} has unknown field "${key}"`);
    }
  }
  const record = data as Record<string, unknown>;
  const version = record['version'];
  if (version !== 1) {
    throw new ConfigError(
      version === undefined
        ? `${lockName} has no "version": this hactl reads version 1`
        : `${lockName} version ${JSON.stringify(version)} is not supported: this hactl reads version 1`
    );
  }
  const items = record['items'];
  if (items === null || typeof items !== 'object' || Array.isArray(items)) {
    throw new ConfigError(`${lockName} "items" must be an object mapping sync kinds to ids`);
  }
  const lock: SyncLock = {};
  for (const [kind, ids] of Object.entries(items)) {
    if (!isSyncKind(kind)) {
      throw new ConfigError(`${lockName} has unknown kind "${kind}"`);
    }
    if (ids === null || typeof ids !== 'object' || Array.isArray(ids)) {
      throw new ConfigError(`${lockName} "items" "${kind}" is not an object of lock entries`);
    }
    const tracked = syncKind(kind).sync.tracking !== undefined;
    const entries: Record<string, LockEntry> = Object.create(null);
    for (const [id, entry] of Object.entries(ids)) {
      if (!validId(syncKind(kind), id)) {
        throw new ConfigError(`${lockName} "${kind}" has an invalid id: "${id}"`);
      }
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new ConfigError(`${lockName} "${kind}" "${id}" is not a lock entry object`);
      }
      for (const key of Object.keys(entry)) {
        if (key !== 'hash' && key !== 'id') {
          throw new ConfigError(`${lockName} "${kind}" "${id}" has unknown field "${key}"`);
        }
      }
      const fields = entry as Record<string, unknown>;
      const hash = fields['hash'];
      if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) {
        throw new ConfigError(`${lockName} "${kind}" "${id}" does not hold a SHA-256 hash`);
      }
      const stableId = fields['id'];
      if (tracked) {
        if (typeof stableId !== 'string' || stableId === '') {
          throw new ConfigError(`${lockName} "${kind}" "${id}" lacks the registry "id"`);
        }
        entries[id] = { hash, id: stableId };
      } else {
        if (stableId !== undefined) {
          throw new ConfigError(`${lockName} "${kind}" "${id}" must not hold "id"`);
        }
        entries[id] = { hash };
      }
    }
    lock[kind] = entries;
  }
  return lock;
}

/** Writes the lock with only non-empty kinds, in spec order, ids sorted. */
export function lockDocument(lock: SyncLock) {
  const items: Record<string, Record<string, LockEntry>> = {};
  for (const kind of syncKinds) {
    const ids = lock[kind];
    if (ids !== undefined && Object.keys(ids).length > 0) {
      items[kind] = Object.fromEntries(Object.entries(ids).sort(([a], [b]) => a.localeCompare(b)));
    }
  }
  return { version: 1, items };
}

/** The lock hash of a live read: the kind's own hook, else the file form's hash. */
export function lockHashOf(kind: Syncable, live: PresentLive): string {
  return kind.sync.lockHash?.(live) ?? configHash(live.form);
}

/** The hash to compare a live read with, or undefined when the item is gone. */
export function liveHashOf(kind: Syncable, live: LiveRead): string | undefined {
  if (live.absent) return;
  // An item that moved to YAML no longer is what was synced, even with equal content.
  return live.readOnly === undefined ? lockHashOf(kind, live) : 'read-only';
}

/** The lock entry a present live read verifies into: the hash plus the tracked registry id. */
export function lockEntryOf(kind: Syncable, live: PresentLive): LockEntry {
  const stableId = kind.sync.tracking?.stableId(live);
  return { hash: lockHashOf(kind, live), ...(stableId === undefined ? {} : { id: stableId }) };
}

/** Resolves a tracked item HA may have renamed: its registry id first, then the file id. */
export async function locate(
  env: WriteEnv,
  kind: Syncable,
  id: string,
  stableId: string | undefined,
  read: ItemReader = (target, item) => target.write.read(env, item)
): Promise<{ id: string; live: LiveRead }> {
  const live = await read(kind, id);
  const tracking = kind.sync.tracking;
  if (
    tracking === undefined ||
    stableId === undefined ||
    (live.absent === false && tracking.stableId(live) === stableId)
  ) {
    return { id, live };
  }
  const moved = await tracking.currentId(env, stableId);
  if (moved !== undefined && moved !== id) {
    return { id: moved, live: await read(kind, moved) };
  }
  return { id, live };
}

/** Files and locked items of the workspace, or of one kind. */
export async function workspaceItems(root: string, stored: SyncLock | undefined, only?: SyncKind) {
  const kinds = only ? [only] : syncKinds;
  const items = await scanWorkspace(root, kinds);
  if (!stored && !items.length) throw notAWorkspace();
  const present = new Set(items.map(({ kind, id }) => `${kind}:${id}`));
  const missing = kinds.flatMap((kind) =>
    Object.keys(stored?.[kind] ?? {})
      .filter((id) => !present.has(`${kind}:${id}`))
      .map((id) => ({ kind, id, path: undefined }))
  );
  return [...items, ...missing];
}
