import { syncKind } from '../kinds/index.ts';
import type { WriteEnv } from '../kinds/kind.ts';
import type { ItemReader } from './ahead.ts';
import { liveHashOf, locate, type LockEntry } from './lock.ts';
import type { Target } from './workspace.ts';

/** What happened to an item on each side since the last sync. An unchanged side is absent. */
export interface Changes {
  readonly local?: 'added' | 'modified' | 'deleted';
  readonly remote?: 'added' | 'modified' | 'deleted' | 'renamed' | 'unknown';
  /** The ID a renamed entity has in HA; its file and lock entry still use the old one. */
  readonly newId?: string;
  /** Both sides changed and ended up equal, so only the lock is behind. */
  readonly same?: true;
}

/** One line of output of a command that changes a side. */
export type Row<Operation extends string> = Target & Changes & { readonly operation: Operation };

const sideOf = (base: string | undefined, current: string | undefined) =>
  current === base
    ? undefined
    : current === undefined
      ? 'deleted'
      : base === undefined
        ? 'added'
        : 'modified';

/** Compares content hashes; an undefined one means the item is not there. */
export function changesOf(
  base: string | undefined,
  live: string | undefined,
  file: string | undefined
): Changes {
  const local = sideOf(base, file);
  const remote = sideOf(base, live);
  return {
    ...(local && { local }),
    ...(remote && { remote }),
    ...(local && remote && live === file && { same: true })
  };
}

/** The workspace side alone, for when HA is not asked. */
export const localChange = ({ hash }: LockEntry, file: string | undefined) =>
  changesOf(hash, hash, file);

/** Finds a workspace item in HA, also after a rename, and describes both sides. */
export async function compare(
  env: WriteEnv,
  { kind, id }: Target,
  entry: LockEntry | undefined,
  file: string | undefined,
  read: ItemReader
) {
  const target = syncKind(kind);
  const at = await locate(env, target, id, entry?.id, read);
  const changes: Changes =
    entry && at.id !== id
      ? { ...localChange(entry, file), remote: 'renamed', newId: at.id }
      : changesOf(entry?.hash, liveHashOf(target, at.live), file);
  return { live: at.live, changes };
}

export const isConflict = ({ local, remote, same }: Changes) =>
  local !== undefined && remote !== undefined && !same;
