# Proposal

## Why

`hactl sync` is a second write engine (42 requirements): enrollment, private baselines, three-way plans, approval IDs, journals, preimages, recovery, release and layouts. Most of it exists to compensate for keeping ownership and history outside Git. With one uniform `apply`, sync can simply run `get` and `apply` over a folder of files, let Git hold history and review, and keep ownership in a committed lock file.

## What Changes

- **BREAKING** Replace the sync engine with two commands that wrap existing ones: `hactl sync pull [<kind> <id>]` writes live items into the workspace as `hactl get` reads them, and `hactl sync push [--dry-run]` runs `hactl apply` for every change.
- **BREAKING** The workspace layout is fixed by convention: `automations/<id>.yaml`, `scripts/<id>.yaml`, `scenes/<id>.yaml`, `helpers/<domain>.<id>.yaml`, `dashboards/<url-path>.yaml` and `custom_components/<domain>/`. `hactl-sync.json`, its `layout` and `meta` blocks are removed.
- **BREAKING** Ownership lives in a committed `hactl-lock.json` listing managed IDs per kind, written by hactl. A file in the lock is updated, a file not in the lock is created, a locked ID without a file is deleted (pruned), and anything else in HA is never touched. Removing an ID from the lock by hand stops managing it.
- **BREAKING** No state outside the workspace: remove `sync enroll`, `adopt`, `plan`, `apply`, `journal` and `release`, baselines, plan approval, journals, preimages and the `sync/` state folder. The workspace is the source of truth: push overwrites changes made in HA since the last pull, so review with `sync pull`, `git diff` and `sync push --dry-run`.
- Push checks everything it can before its first write, orders operations so dependencies exist first, updates the lock after each verified operation and stops at the first failure.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `git-sync`: every requirement replaced by the wrapper behavior above.
- `contexts`: the state folder requirement is removed; hactl keeps no state.
- `cli`: command classification names `sync pull` and `sync push`; effects, input validation and help requirements consolidate (9 to 6).

## Impact

- Code: `src/sync.ts`, `sync-workspace.ts`, `sync-kinds.ts`, `sync-state.ts`, `state-files.ts` and `commands/sync.ts` are replaced by a small loop over the `apply` kind adapters and `get` reads; the state folder code goes.
- Existing workspaces using `hactl-sync.json` and existing sync state are not migrated.
- Fourth of five ordered changes; depends on `unify-writes-under-apply`.
