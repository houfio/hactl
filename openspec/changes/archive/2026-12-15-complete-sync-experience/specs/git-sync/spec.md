# Sync changes

## ADDED Requirements

### Requirement: Status scope
`hactl sync status [<kind> [<id>]] [--all]` SHALL compare the union of workspace paths and locked IDs against live HA, filtered before remote reads. It SHALL NOT write, invoke Git or discover unrelated HA items. Print a JSON array ordered by lock kind order then ID (ordinal), omitting `clean` unless `--all`. Completed comparisons exit 0 even for conflicts. Invalid inputs or failed reads SHALL fail without partial stdout.

#### Scenario: First push
- **GIVEN** a valid workspace file but no lock
- **WHEN** running `sync status`
- **THEN** it compares the file without starting a workspace; with neither files nor lock it fails `config_error` before connecting

#### Scenario: Narrow selection
- **WHEN** requesting status for a clean script in a workspace that also contains components
- **THEN** the result is `[]` without using SSH; `--all` includes just that script
- **AND** a valid ID absent from both file and lock fails `not_found` without querying HA, while an empty kind selection in a workspace returns `[]`

#### Scenario: Failed remote read
- **WHEN** HA rejects the request for the last selected item
- **THEN** the command propagates the error, not a deletion or a partial list

### Requirement: Status classification
Each row SHALL contain `{ kind, id, status }`. Compare canonical file forms or component manifests against the version 1 base, ignoring comments and formatting. Report observed state, not permission to perform an operation. Unlocked files SHALL report `local_added` if absent remotely, `untracked_match` if identical, or `takeover` if different. Locked items follow the cases below, with tracked renames taking precedence.

#### Scenario: One side changed
- **WHEN** only one side differs from the base
- **THEN** report `local_modified`, `local_deleted`, `remote_modified` or `remote_deleted` according to side and presence, even for protected records

#### Scenario: Both sides compared
- **WHEN** both sides match the base or both differ from it
- **THEN** report `clean` for two base matches, `converged` for the same edit, `converged_deleted` for two absences and `conflict` for divergent edits or edit versus deletion

#### Scenario: Registry rename
- **WHEN** the stable registry ID resolves to a different entity ID
- **THEN** the old ID reports `remote_renamed` with `newId`, `local` (`unchanged`, `modified` or `missing`) and `occupied` (destination file or lock exists), even if the old ID was reused

#### Scenario: Not a validation pass
- **WHEN** a new file targets an absent device
- **THEN** status reports `local_added` but push still cannot create the device

### Requirement: Pull preview
Bare and targeted `sync pull --dry-run` SHALL return an ordered JSON array of `{ kind, id, action }` for the same targets and decisions as execution, without changing HA, files, directories or lock. Actions are `create`, `replace`, `remove`, `rename`, `header`, `lock`, `skip` or `noop`. Include `newId` on rename and `reason` (`local_edits` or `occupied`) on skips. Preserve targeted errors and respect `--force`.

#### Scenario: Actual effects, not just processed IDs
- **WHEN** previewing matching content with a stale header, matching content with only a stale lock, and an unchanged item
- **THEN** report `header`, `lock` and `noop` respectively; file actions take precedence over lock maintenance

#### Scenario: First component pull
- **WHEN** previewing a targeted component not yet present locally
- **THEN** report `create` from manifest comparison without downloading the tree, making a directory or starting a lock

#### Scenario: Conflict parity
- **WHEN** a local edit prevents replacement
- **THEN** a bare preview reports `skip` with `local_edits`, a targeted preview fails `conflict`, and a forced preview shows the actual replacement if otherwise safe

### Requirement: Forget one item
`sync forget <kind> <id>` SHALL remove only that lock entry and its local file or component tree, never contacting HA, SSH, Git or the keychain. Require a valid workspace lock and tracked ID. Print `{ kind, id, path, removeLocal, dryRun }` with booleans indicating path removal and preview. `--dry-run` SHALL perform the same checks without writing. Keep the version 1 lock even when empty.

#### Scenario: No longer managing an item
- **WHEN** forgetting a matching script
- **THEN** `removeLocal` is true and the next push neither recreates nor deletes the script

#### Scenario: Cancel a pending deletion
- **WHEN** forgetting a locked ID whose path is already absent
- **THEN** remove only the entry and report `removeLocal: false`; no lock fails `config_error` and an untracked ID fails `not_found` without touching its path

#### Scenario: Local edits
- **WHEN** a valid file or component manifest differs from its base
- **THEN** refuse with `conflict` unless `--force` accepts discarding it; malformed input, unsafe paths and invalid locks remain errors even with force

#### Scenario: Interrupted forget
- **WHEN** lock removal fails or the process stops between lock and path removal
- **THEN** the original path still exists; an interrupted forget never leaves a newly missing path with a live lock entry that could trigger HA deletion

### Requirement: Workspace writer exclusion
Mutating sync commands SHALL exclude each other in the same workspace before planning through the last checkpoint. A busy or abandoned guard SHALL fail with `conflict` and recovery guidance, never overridden by `--force`. Status and previews SHALL NOT create a guard and SHALL refuse an observed active writer. Independent workspaces SHALL NOT block each other.

#### Scenario: Second writer
- **WHEN** a second process tries to forget an item during push
- **THEN** it fails before side effects; the first process releases its guard on normal exit or handled failure

### Requirement: Stale plans
Before each mutation sync SHALL recheck the affected local input, destination and lock against the plan, accounting for its own completed steps. Push SHALL also check fresh live identity, existence and content immediately before each HA write. Unexpected drift SHALL stop execution with `conflict` even with `--force`. Deferred entity checks still run after their providers are created.

#### Scenario: A later item changes
- **GIVEN** an operator forced a known conflict
- **WHEN** HA changes the item again or a previously absent target appears before its write
- **THEN** push does not overwrite it or attempt later operations, and reports the failed item and completed count

#### Scenario: Local edit after planning
- **WHEN** an editor changes a file after the initial comparison but before pull or forget removes it
- **THEN** the edit survives, and the error identifies the path and explains how to reconcile it

### Requirement: Recoverable progress
Pull SHALL checkpoint each completed change to the lock before advancing. Sync SHALL stop on checkpoint failure, retain prior verified progress, identify the affected item and distinguish an uncertain outcome from a confirmed rejection. It SHALL NOT blindly replay a write or assume a lost reply means nothing changed. Preserve existing push order and successful execution formats.

#### Scenario: Lost write reply
- **WHEN** a create succeeds in HA but its reply is lost
- **THEN** no unverified hash is recorded; guidance points to status and preview, and retrying an identical same-ID file adopts it without creating again

#### Scenario: Partial pull
- **WHEN** the second item fails after the first completes
- **THEN** the first file and its lock entry agree and later items are untouched

## MODIFIED Requirements

### Requirement: Push operations
`hactl sync push` SHALL plan one `hactl apply` per managed item, subject to existing kind protections and conflict checks:

| File | Locked | Plan |
| --- | --- | --- |
| Present | Yes | Update or no-op; recreation requires conflict resolution |
| Present | No | Create if absent, adopt if equal, otherwise require explicit takeover |
| Missing | Yes | Delete if present, otherwise unlock |
| Missing | No | Unmanaged: never read or change |

#### Scenario: New file
- **WHEN** the workspace gains `scripts/wake_up.yaml` and the user pushes
- **THEN** the script is created and `wake_up` is added to the lock

#### Scenario: Prune
- **GIVEN** `evening_lights` is locked
- **WHEN** the user deletes `automations/evening_lights.yaml` and pushes
- **THEN** the automation is deleted in HA and removed from the lock

#### Scenario: Unmanaged item
- **GIVEN** HA has automation `kitchen_motion`, which is neither locked nor a file
- **WHEN** the user pushes
- **THEN** `kitchen_motion` is not changed or deleted

### Requirement: Push refuses HA-side edits
Push SHALL flag non-noop items whose live content differs from the lock (including deletion) and differing unlocked files with live counterparts. Preview SHALL mark these `conflict: true` even with `--force`. Before any write, push SHALL name all such conflicts and fail `conflict` unless forced. Force accepts only these known content conflicts. A matching item SHALL only refresh or establish its lock.

#### Scenario: UI edit not pulled
- **GIVEN** a locked automation was edited in the HA UI after the last pull, and its file was edited locally
- **WHEN** the user pushes
- **THEN** push fails with `conflict` naming the automation, and HA, the workspace and the lock are unchanged

#### Scenario: Delete after a UI edit
- **GIVEN** a locked script was edited in the HA UI and its file was deleted locally
- **WHEN** the user pushes
- **THEN** push fails with `conflict` and the script still exists

#### Scenario: Deleted in the UI but still in the workspace
- **GIVEN** a locked helper was deleted in HA and its file is unchanged
- **WHEN** the user pushes
- **THEN** push fails with `conflict` instead of re-creating it

#### Scenario: Forced push
- **GIVEN** the automation from "UI edit not pulled"
- **WHEN** running `hactl sync push --force`
- **THEN** HA holds the workspace version and the lock records its hash

#### Scenario: Same edit on both sides
- **GIVEN** a locked script was changed identically in the HA UI and in its file
- **WHEN** the user pushes
- **THEN** nothing is written to HA and the lock records the new hash

#### Scenario: Taking over an unlocked item
- **GIVEN** an unlocked automation differs from an existing HA automation with that ID
- **WHEN** pushing alongside an unrelated new file
- **THEN** neither is written without `--force`; a reviewed forced push can update and lock the automation

#### Scenario: Identical unlocked item
- **WHEN** pushing an unlocked file matching HA after normalization
- **THEN** record its lock without writing HA, even without force

### Requirement: Pull follows entity renames made in HA
When a locked entity's registry ID carries another entity ID, pull SHALL move its file and lock entry to the new ID and refresh it. Local edits block the move unless forced. A file or lock entry at the destination always blocks it. A blocked move SHALL preserve both paths and entries: bare pull reports `skipped`, targeted pull of the old ID fails `conflict`.

#### Scenario: Renamed in the UI
- **GIVEN** locked `entities/light.lamp.yaml` has no local edits, and the entity was renamed to `light.reading_lamp` in the HA UI
- **WHEN** running `hactl sync pull`
- **THEN** the file and lock move to `light.reading_lamp` and `renamed` includes `from: light.lamp`

#### Scenario: Targeted pull of the old ID
- **GIVEN** the rename from "Renamed in the UI"
- **WHEN** running `hactl sync pull entity light.lamp`
- **THEN** the file and lock entry move to `light.reading_lamp` and the result's `id` is `light.reading_lamp`

#### Scenario: Renamed in the UI with local edits
- **GIVEN** locked `entities/light.lamp.yaml` was edited locally, and the entity was renamed in the HA UI
- **WHEN** running `hactl sync pull`
- **THEN** the file and lock entry are unchanged and `light.lamp` is listed in `skipped`

#### Scenario: Occupied destination
- **WHEN** forcing a targeted pull to a destination already in the lock
- **THEN** it fails `conflict` even if that destination file is missing
