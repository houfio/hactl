# Proposal

## Why

To delete a resource with sync today, you replace its manifest entry with an explicit `delete: true` tombstone, and removing an entry silently stops managing the resource. That makes the workspace a list of edits rather than a declaration of the owned end state: a migration that retires configs has to keep tombstones around, and a removed entry leaves the resource running in HA without any notice. Sync already records which IDs this enrollment owns (their accepted baselines), so it can infer deletes from the workspace the way declarative migration tools do, with the same plan and approval guards.

## What Changes

- **BREAKING** The workspace declares the full owned set. An ID that has an accepted baseline in the current enrollment but no manifest entry plans as a delete ("pruned"), shown and approved in the plan like any other write.
- A prune is proposed only while HA still matches the baseline. If HA changed the resource since, the prune is blocked; if HA no longer has it, it plans as converged and apply forgets the baseline without a write.
- A verified prune removes the baseline, so the ID is no longer owned. Missing body files are still an error and never cause deletes.
- **BREAKING** Tombstones are removed: the manifest rejects `delete: true` entries. Deleting an ID this enrollment never owned stays impossible.
- **BREAKING** `sync pull --accept-deletion` imports an HA deletion by removing the entry, its file and its baseline instead of writing a tombstone.
- New `hactl sync release <kind> <id>` stops managing an ID without changing HA: it removes the manifest entry, its file or directory, and the baseline. It refuses when the local body has unapplied changes relative to the baseline. It also releases a baselined ID whose entry is already gone, for example when a prune is blocked.
- Plan review and `--summary` mark pruned items so deletes stand out.
- Custom components keep refusing deletes: a removed component entry with a baseline plans as blocked and points to `sync release`.
- `sync --help`, `sync plan --help`, `sync pull --help` and the new `sync release --help` describe the owned set, pruning, release and that lost private state forgets pending prunes.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `git-sync`: the manifest no longer has deletion entries; deletes come from baselined IDs without an entry; `pull --accept-deletion` removes the entry; adds `sync release`; component, dashboard, helper and unbaselined-entry rules drop their tombstone wording.

## Impact

- `src/sync.ts`: planning adds pruned items for baselined IDs without an entry; apply preflight pairs plan items by identity instead of manifest position; verified prunes and converged absences forget baselines, including during recovery; `pull --accept-deletion` and the new release share an entry-removal export path with local intent recovery.
- `src/sync-workspace.ts`, `src/sync-kinds.ts`: remove the tombstone entry shape and its desired state.
- `src/commands/sync.ts`: new `release` route and updated help.
- `tests/sync.test.ts`, `tests/sync-kinds.test.ts`: replace tombstone cases with prune and release cases.
- Existing workspaces with tombstones fail manifest validation and need the entries removed.
