/** What happened to an item on each side since the last sync. An unchanged side is absent. */
export interface Changes {
  readonly local?: 'added' | 'modified' | 'deleted';
  readonly remote?: 'added' | 'modified' | 'deleted' | 'renamed' | 'unknown';
  /** Both sides changed and ended up equal, so only the lock is behind. */
  readonly same?: true;
}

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

/** A renamed entity: its file and lock entry still use the old ID. */
export const renamed = (base: string, file: string | undefined, newId: string) => ({
  ...changesOf(base, base, file),
  remote: 'renamed' as const,
  newId
});

export const isConflict = ({ local, remote, same }: Changes) =>
  local !== undefined && remote !== undefined && !same;
