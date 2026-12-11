# Design

## Context

Sync is a loop over the `apply` kind adapters (`sync-as-apply-wrapper`). Each adapter's `read` returns the live item's file form, and `prepare` turns a parsed file into the canonical form push compares against. `apply --if-hash` already refuses stale writes for a single item. That design rejected hashes in the lock to avoid bringing back baselines; this change adds exactly one hash per item and nothing else.

## Goals / Non-Goals

**Goals:**
- Detect, without state outside the workspace, that HA or the workspace changed an item since the last pull or push.
- Keep comments and formatting in files a pull does not need to change.

**Non-Goals:**
- Three-way merges, field-level change tracking, history, journals, plan approval or recovery: Git covers these.
- Guarding takeovers of unlocked items: the file is a deliberate create, and `--dry-run` shows the overwrite.
- Preserving comments in a file pull does replace (a possible later change).

## Decisions

- **One hash, file form.** The lock hash is `configHash` of the canonical file form, or the manifest hash for a component. Live side: `configHash(live.form)`. Workspace side: `configHash` of the form `prepare` returns for the parsed file, the same normalization push uses to detect no-ops. For automations, scripts and scenes this differs from the stored-config `hash` that `get` prints, so sync computes its own instead of reusing `live.hash`. Alternative: store `live.hash`; rejected because it cannot be compared with a workspace file.
- **Checks reuse the existing reads.** Push already reads every planned item before writing, and pull reads every item it writes, so conflict checks add no requests.
- **Push conflicts are all-or-nothing in preflight.** All conflicts are collected and reported together, before the first write, like the other preflight checks. Alternative: per-item `--if-hash` at write time; rejected because a push would stop halfway on a conflict that was knowable upfront. The existing read-to-write race inside one push is unchanged.
- **Pull decision per item.** Missing file: write. File matches live: leave it, record the hash. No local edits: overwrite, record the hash. Local edits: skip (bare pull) or `conflict` (targeted pull), unless `--force`. The comparison is in file form, so comments and formatting never count as edits.
- **Recorded hash after a write.** Push records `configHash(desired.form)` after the read-back verifies it, and rewrites the lock after each verified operation as before.
- **Lock layout.** Kinds in spec order, IDs sorted, written as indented JSON so each item is one line and unrelated items rarely conflict in Git merges.

## Risks / Trade-offs

- [The lock changes on every pulled or pushed edit, not only on ownership changes] → The hash changes in the same commit as its file, so diffs stay paired.
- [A normalization difference between `read` and `prepare` would make an unchanged file look edited] → Tests pull then push each kind and expect no-ops and no `skipped` items.
- [A file with an active-token value scrubbed by pull differs from live] → Such a file is reported as edited; acceptable for an item that embeds hactl's own token.

## Migration Plan

None. Old ID-list locks fail with `config_error`; re-create the lock with `hactl sync pull <kind> <id>` for each managed item.
