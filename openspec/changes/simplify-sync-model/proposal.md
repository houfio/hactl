# Proposal

## Why

Sync compares a file, Home Assistant and the last synced version, but presents this in a way that is hard to follow. One change made in Home Assistant blocks a push of unrelated files, while pull skips files with local edits. Status, previews and results each describe the same situation in other words, and every command accepts different targets.

## What Changes

- **BREAKING** `sync push` sends only what changed in the workspace. It leaves items that changed only in Home Assistant alone and reports them as skipped. A change on both sides is still a conflict. `--force` still makes Home Assistant match the files.
- **BREAKING** `sync status` describes each side with `local` and `remote` instead of one of 14 combined words.
- **BREAKING** Pull, push and forget print one list of rows with the same words, for a preview and for the real run. Items without a change are left out.
- **BREAKING** Status, pull and push accept `[kind] [ids...]`. A kind alone selects its tracked items and files. Forget keeps requiring IDs.

The lock file, the comment hactl keeps at the top of device files, deleting an item by deleting its file, and the checks before and after each write stay as they are.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `git-sync`: Change what push sends, and unify targets, change descriptions and results.

## Impact

Changes the sync commands, their output and help, and `check --workspace`, which no longer reports items that changed only in Home Assistant as conflicts. Scripts that read sync output need updating. The lock format and workspace files stay valid.
