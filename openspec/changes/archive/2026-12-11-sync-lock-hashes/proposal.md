# Proposal

## Why

`hactl-lock.json` holds only IDs, so `sync push` silently overwrites edits made in the Home Assistant UI since the last pull, and `sync pull` silently replaces local edits that are not pushed yet. The only defenses are reviewing `push --dry-run` (which still races with UI edits) and avoiding pulls, and pulls also strip comments from files that did not change.

## What Changes

- **BREAKING** The lock maps each managed ID to the hash of its file form as last pulled or pushed: `{ "<kind>": { "<id>": "<sha256>" } }`. Existing ID-list locks fail with `config_error` and are not migrated.
- `sync push` refuses with `conflict`, before writing anything, when a locked item changed or disappeared in HA since its lock hash was recorded. `push --dry-run` marks such operations with `conflict: true`.
- `sync pull` leaves a file untouched when it already matches the live item, so its comments and formatting survive.
- `sync pull` does not replace a file with local edits (its content no longer matches its lock hash): a bare pull skips it and lists it in `skipped`, a targeted pull fails with `conflict`.
- `--force` on `sync push` and `sync pull` skips these checks.
- The "workspace is the source of truth" rule and its help text are replaced by the conflict rules above.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `git-sync`: lock file format, both pull requirements and push preview change; push and pull gain conflict detection and `--force`; "Workspace is the source of truth" is removed.

## Impact

- Code: `src/commands/sync.ts` (lock parsing and writing, pull, push preflight), `tests/git-sync.test.ts`, `hactl sync` help.
- Workspaces must re-create their lock with `hactl sync pull <kind> <id>` per item.
- No new state outside the workspace and no change to `hactl apply`.
