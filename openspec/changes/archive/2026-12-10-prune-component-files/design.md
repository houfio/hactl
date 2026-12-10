# Design

## Context

See proposal.md for the motivation. Relevant current behavior in `src/components.ts`:

- `pushComponent` is shared by `components push`, sync apply and component rollback. It diffs desired and live manifests into `added`, `changed` and `omitted`, fetches the bytes of `changed` files for the backup (rejecting the active token), then sends one SSH call.
- `writeScript` stages a tar, verifies the staged hashes, rechecks the live manifest hash (`guardMismatch`) and moves each staged file into place, printing `moved <path>`.
- `classifyWrite` uses the read-back manifest and the `moved` lines to report each written file as verified, unknown or untouched.
- Manifests exclude `__pycache__` folders and `.pyc` files, so the live guard covers exactly the manifest files.
- Sync blocks omitted files in `planBlocked` (`src/sync-kinds.ts`), saves component preimages under the journal's preimage folder with only the replaced files, and the `prune-owned-resources` change blocks a removed component entry naming `sync release`.

## Goals / Non-Goals

**Goals:**
- One remote primitive for writing and removing files, used by sync, `components push --remove-missing` and (unchanged, without removals) rollback.
- Removals that are guarded, backed up, reported per file and recoverable like writes.

**Non-Goals:**
- Importing component deletions from HA, or `pull --accept-deletion` for components.
- Detecting YAML-configured component setup or loaded-but-unconfigured domains.
- Rollback that removes files, or restoring a whole pruned component through `rollback`: sync preimages stay private, as today.

## Decisions

### Extend the existing write script with a removal list
The tar gains a `remove` file listing relative paths (one per line, NUL-free, validated locally against the live manifest so every path is a regular file inside the tree). After the guard and the moves, the script removes each listed path with `rm -f -- "$dir/$p"`, printing `removed <path>`, then removes now-empty parent folders up to `$dir`, treating a folder that holds only `__pycache__` as empty. Moving before removing means an interrupted run leaves extra old files rather than missing new ones. Alternative considered: a separate removal SSH call. Rejected: two calls need two guards and leave a window between write and removal.

### Whole-component removal is a mode of the same script
A prune sends no files and `expected` set to the live hash, plus a `purge` flag. After the guard the script removes every manifest file as above, then the remaining `__pycache__` folders and `.pyc` files, then `$dir` itself with `rmdir`, so anything unexpected left behind fails the removal instead of being deleted recursively. Read-back must confirm absence.

### Backups cover removed files
`pushComponent` fetches the tree when anything is changed or removed and passes both to `saveBackup`. The standard backup format already stores a file list and the live manifest, so removed files are just more entries; rollback lays them back over the live tree with no change to its code path. The sync preimage records `removed` alongside `replaced`.

### Removal outcome classification
`classifyWrite` gains the removal list and the `removed` lines: absent in read-back is verified; present and not printed is untouched; otherwise unknown. With no read-back, every written and removed path is unknown. Sync keeps its rule that only a verified final manifest advances the baseline.

### Integration-entry check
Planning a component prune reads `config_entries/get` and blocks when any entry's `domain` equals the component domain, listing the entry IDs. `executeComponentWrite` repeats the read before `beforeDispatch` and fails with `conflict`. Alternative considered: also blocking while the domain appears in HA's loaded components. Rejected: a removed entry keeps the domain loaded until restart, which would force a restart before every prune.

### `components push --remove-missing`
Without the flag the omitted-file refusal stays and names the flag. With it, `--if-hash` is required (an absent tree has nothing to remove, so `--if-absent` with the flag is a usage error), and an empty source fails before connecting.

## Risks / Trade-offs

- [Removing files over SSH is destructive] → Same live-hash guard as writes, paths limited to the live manifest inside the tree, backups before dispatch, `rmdir` instead of recursive removal for the folder.
- [Pruned component loaded via YAML breaks HA config on restart] → Not detected; stated in `sync --help`, and the journal marks the restart so it is a deliberate step.
- [Old `.pyc` files of removed modules] → Python ignores `__pycache__` bytecode without a source file, so leftovers in surviving folders are harmless; empty-folder cleanup removes the rest.
- [The SSH test double only records commands and the scripts are BusyBox-only, so unit tests cannot execute them] → Unit tests cover the TypeScript side through the test double (script inputs, exit-code handling, classification, interruption). The generated scripts are additionally executed for real in a BusyBox container on the local podman instance, covering removal, nested folders, purge, a guard mismatch and a partial run.
