# Proposal

## Why

Users can preview a push but cannot see which side changed, preview local replacements or stop managing an item without editing the lock. A new file can silently overwrite an existing HA item, and plans can go stale while earlier operations run.

## What Changes

- Add `sync status [<kind> [<id>]] [--all]` to compare workspace, last sync and live HA without writing. Report drift, not proposed mutations.
- Add `sync pull [<kind> <id>] --dry-run` to show local effects, including skips, renames and lock-only changes. Keep existing execution output.
- Add offline `sync forget <kind> <id> [--dry-run] [--force]` to remove one managed path and its lock entry, never the HA item.
- **BREAKING**: push may adopt an identical unlocked item without an HA write, but a differing existing item now blocks the batch unless explicitly forced. Show this in previews and migration guidance.
- Serialize workspace writers, recheck preconditions before mutation, checkpoint pull progress and make conflicts and interrupted operations recoverable. Keep `--force` limited to known content conflicts.

## Capabilities

### New Capabilities

None. The new commands extend the existing synchronization model.

### Modified Capabilities

- `git-sync`: comparison, previews, ownership, concurrency, checkpoints and recovery.
- `cli`: classify sync commands by effect and document safe workflows in offline help.

## Impact

Changes sync commands, kind hooks, CLI documentation, README and tests. Scripts relying on implicit takeover must review the new conflict policy. Preserve version 1 lockfiles, existing successful execution shapes, standalone `apply`, and Git independence. No daemon, merge engine, journal, new dependency or migration.
