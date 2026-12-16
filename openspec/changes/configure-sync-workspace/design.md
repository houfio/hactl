# Design

## Context

`src/local/settings.ts` currently shares one schema between project and global settings. Environment selection bypasses both, and project selection writes a new context-only object. `src/sync/guard.ts` already scopes locking and checkpoints to a root, but pull, push, status and offline forget supply the caller's directory. See proposal.md for motivation.

## Goals / Non-Goals

- Resolve one stable root per sync invocation without changing the process directory, context precedence or resource engines.
- Keep managed files, writer exclusion and ownership state together. Preserve workspace-relative output across invocation locations.
- No parent lock search, workspace CLI, environment variable, global workspace setting, Git discovery, automatic relocation or lock migration.

## Decisions

1. **Use the project file, not the lock.** Configuration must work before the first pull. A project-level lock paired with a changed resource path could turn a directory change into apparent mass deletion. Keep `hactl-lock.json` version 1 and the existing guard inside the selected directory.
2. **Separate selection from path resolution.** Reuse nearest-file discovery and strict JSON reading with separate project and global schemas. Validate workspace syntax on project reads; only sync inspects its filesystem path. Keep the environment shortcut for context selection, but independently load the project for sync. Preserve the original workspace string when updating `context` in the current folder. Do not copy keys from ancestors.
3. **Resolve at the sync boundary.** Pass the invocation directory and whether this is a targeted pull to the common workspace entry point. Retain the original command context for HA selection. Use the resolved root for every scan, lock, guard, staging path and cleanup, including forget; do not resolve HA credentials for forget. Keep `itemPath` workspace-relative. An explicit `.` anchors to the settings file; omission does not.
4. **Validate before normalizing.** Reject unsafe segments including `..` before path normalization, accounting for both separator styles and Windows roots. Check containment and inspect every existing component below the project with `lstat`; checking the final directory alone misses intermediate links. Recheck before writes and checkpoints, failing on path substitution rather than switching roots during a run.
5. **Bootstrap deliberately.** Treat a missing root as empty only for targeted pull. Preview uses the normal read-only planning path without creating a guard. For execution, validate the target and create missing directories one component at a time, checking each before taking the workspace guard. Re-read the lock under the guard; never assume a directory stayed empty. Leave no managed file or lock on failed initial HA reads; remove only empty directories demonstrably created by this invocation when safe.

## Risks / Trade-offs

- A nested project shadows the outer project, even with no workspace key. Show this in help rather than merging settings or guessing from a nearby lock.
- A path returned by pull may not be directly usable as `apply --file` from another directory. Document the distinction with `ha/scripts/evening.yaml` versus the reported `scripts/evening.yaml`.
- An environment override previously bypassed malformed project files for context selection. Sync must still reject an unreadable or invalid project rather than operate on the wrong directory. Non-sync context selection stays unchanged.
- Filesystem checks cannot make arbitrary concurrent directory replacement atomic. Use existing stale-plan checks and writer exclusion, and test observable path changes before mutation.

## Migration Plan

No action for existing layouts. To adopt, stop concurrent syncs, move the managed folders, singleton files and lock together into the chosen directory, then set `workspace` and check `sync status --all` and `sync push --dry-run`. To roll back, remove the key and run from the workspace, or move the complete workspace back. Remove the key before using clients that reject it.
