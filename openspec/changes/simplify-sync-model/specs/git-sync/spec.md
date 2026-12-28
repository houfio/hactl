# Spec Delta

## MODIFIED Requirements

### Requirement: Pull everything managed
Without a target, `hactl sync pull` SHALL refresh every locked ID from HA, leaving unmanaged files untouched.

Without `--force`, skip items whose file was edited or deleted, and keep their files and lock entries even if deleted in HA. Otherwise remove both for deleted items. Check [renames](#requirement-pull-follows-entity-renames-made-in-ha) before treating an ID as deleted.

#### Scenario: Edited in the UI
- **GIVEN** a locked script was changed in the HA UI and its file has no local edits
- **WHEN** running `hactl sync pull`
- **THEN** its file holds HA's version and `git diff` shows the change

#### Scenario: Deleted in the UI
- **GIVEN** a locked helper was deleted in HA and its file has no local edits
- **WHEN** running `hactl sync pull`
- **THEN** its file and lock entry are removed

#### Scenario: Unpushed local edit
- **GIVEN** a locked helper's file was edited locally and not pushed
- **WHEN** running `hactl sync pull`
- **THEN** the file and its lock entry are unchanged and the helper has a `skip` row with `local: "modified"`

#### Scenario: Deletion that is not pushed yet
- **GIVEN** a locked script's file was deleted and HA still has the script
- **WHEN** running `hactl sync pull` without IDs
- **THEN** the file stays deleted and the script has a `skip` row with `local: "deleted"`; naming the script or using `--force` restores the file

### Requirement: Locked entities are found by their registry ID
Sync SHALL look up a locked entity by the internal registry ID in its lock entry's `id` first, and by its entity ID when no registry entry has that ID, recording the entity's current registry ID after every pull and verified push operation.

#### Scenario: Workspace pushed to another instance
- **GIVEN** `light.kitchen` is locked with a registry ID another instance does not have, and that instance has `light.kitchen`
- **WHEN** the user pushes to that instance with `--force`
- **THEN** push updates `light.kitchen` and the lock records that instance's registry ID

#### Scenario: Entity re-registered under the same entity ID
- **GIVEN** `light.kitchen` is locked, and its integration was removed and added again so the entity has a new registry ID
- **WHEN** running `hactl sync pull`
- **THEN** its file is refreshed from `light.kitchen` and the lock records the new registry ID

### Requirement: Pull follows entity renames made in HA
When a locked entity's registry ID carries another entity ID, pull SHALL move its file and lock entry to the new ID and refresh it. Local edits block the move unless forced. A file or lock entry at the destination always blocks it. A blocked move SHALL preserve both paths and entries: pull without IDs reports `skip`, targeted pull of the old ID fails `conflict`.

#### Scenario: Renamed in the UI
- **GIVEN** locked `entities/light.lamp.yaml` has no local edits, and the entity was renamed to `light.reading_lamp` in the HA UI
- **WHEN** running `hactl sync pull`
- **THEN** the file and lock move to `light.reading_lamp`, with a `rename` row for `light.lamp` that has that `newId`

#### Scenario: Targeted pull of the old ID
- **GIVEN** the rename from "Renamed in the UI"
- **WHEN** running `hactl sync pull entity light.lamp`
- **THEN** the file and lock entry move to `light.reading_lamp`, with the same `rename` row

#### Scenario: Renamed in the UI with local edits
- **GIVEN** locked `entities/light.lamp.yaml` was edited locally, and the entity was renamed in the HA UI
- **WHEN** running `hactl sync pull`
- **THEN** the file and lock entry are unchanged and `light.lamp` has a `skip` row

#### Scenario: Occupied destination
- **WHEN** forcing a targeted pull to a destination already in the lock
- **THEN** it fails `conflict` even if that destination file is missing

### Requirement: Header refresh on matching files
For kinds that define a header, when a file matches the live item, pull SHALL bring only its first line in line with the current header: replace a first line starting with `# hactl:` that differs, remove it when there is no header, and insert the header above the first line when that line does not start with `# hactl:`. Every other byte SHALL stay unchanged. Files with local edits SHALL keep their header as is.

#### Scenario: Stale header replaced
- **GIVEN** a locked device file matches HA, holds user comments, and its first line is `# hactl: Acme X1 Lamp, Old name (zha)` while HA now names the device `Desk lamp`
- **WHEN** running `hactl sync pull`
- **THEN** only the first line changes, to `# hactl: Acme X1 Lamp, Desk lamp (zha)`, and the user comments and formatting are unchanged

#### Scenario: Header inserted above a user comment
- **GIVEN** a locked device file matches HA and starts with the user comment `# under the desk`
- **WHEN** running `hactl sync pull`
- **THEN** the device header is inserted as the first line and `# under the desk` follows it unchanged

#### Scenario: Current header left alone
- **GIVEN** a locked device file matches HA and starts with its current header
- **WHEN** running `hactl sync pull`
- **THEN** the file is byte-for-byte unchanged

#### Scenario: Edited file keeps its header
- **GIVEN** a locked device file with local edits and a stale header
- **WHEN** running `hactl sync pull`
- **THEN** the file is unchanged and has a `skip` row

### Requirement: Push operations
`hactl sync push` SHALL plan one `hactl apply` per item in scope, subject to kind protections and conflict checks:

| File | Locked | Plan |
| --- | --- | --- |
| Changed | Yes | Update; recreation requires conflict resolution |
| Unchanged | Yes | Skip if HA changed, otherwise nothing |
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

### Requirement: Push preview
`sync push --dry-run` SHALL extend its [rows](#requirement-operation-rows) with the details of [apply previews](../apply/spec.md#requirement-dry-run-preview), without HA, workspace or lock changes. Mark what a run with the same options would refuse with `conflict: true`. Report pending references in `deferred` using the same shape as `issues` plus `reason: "entity_registration"`. Include a `noop` for an unchanged item only when it has deferred checks, issues or errors.

#### Scenario: Review before pushing
- **WHEN** running `hactl sync push --dry-run` after editing one automation
- **THEN** it prints one `update` with its diff and changes nothing

#### Scenario: Preview a conflict
- **GIVEN** a locked automation was edited locally and in the HA UI
- **WHEN** running `hactl sync push --dry-run`
- **THEN** its `update` has `local` and `remote` set to `modified` and `conflict: true`, and nothing changes; with `--force` the preview has no `conflict`

#### Scenario: Preview an invalid automation
- **GIVEN** a changed automation file puts `alias` inside a `repeat` block
- **WHEN** running `hactl sync push --dry-run`
- **THEN** its operation lists the problem in `errors` as `hactl apply --dry-run` does, and nothing changes

### Requirement: Push refuses HA-side edits
Push SHALL refuse an item that changed both in the workspace and in HA with different results, including deletions, and an unlocked file that differs from a live item. Before any write it SHALL name all such conflicts and fail with `conflict` unless forced. Force accepts only these known content conflicts. A matching item SHALL only refresh or establish its lock.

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
- **THEN** it is skipped instead of re-created; `--force` re-creates it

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

### Requirement: Push refuses entities renamed in HA
When a locked entity's registry ID now carries another entity ID and its file has local changes, push SHALL fail before its first write with `conflict`, even with `--force`, naming both IDs and hinting to run `hactl sync pull`. Without local changes it SHALL be skipped, also with `--force`.

#### Scenario: Push after a UI rename
- **GIVEN** locked `light.lamp` was renamed to `light.reading_lamp` in the HA UI and its file was edited locally
- **WHEN** running `hactl sync push --force`
- **THEN** push fails with `conflict` naming `light.lamp` and `light.reading_lamp` and writes nothing

### Requirement: Entities and devices are never created
An entity or device file whose item HA does not have SHALL fail push before writing with `not_found`, or with `conflict` when its ID is locked and the file changed. An unlocked entity file is the exception when the same push creates a helper, script, scene or automation: it SHALL be checked again right before its write and fail then if the entity is still absent. `push --dry-run` SHALL mark it `pending: true`.

#### Scenario: Metadata for a helper the push creates
- **GIVEN** the workspace adds `helpers/input_boolean.guest_mode.yaml` and `entities/input_boolean.guest_mode.yaml` with aliases
- **WHEN** the user pushes
- **THEN** the helper is created, then the entity's aliases are set, and both are locked

#### Scenario: Preview of a pending entity
- **GIVEN** the workspace from "Metadata for a helper the push creates"
- **WHEN** running `hactl sync push --dry-run`
- **THEN** the entity's operation has `pending: true` and nothing changes

#### Scenario: Entity that does not appear
- **GIVEN** the workspace adds `helpers/input_boolean.guest_mode.yaml` and `entities/input_boolean.guest.yaml`, an entity no operation creates
- **WHEN** the user pushes
- **THEN** the helper is created and locked, and push fails with `not_found` naming `input_boolean.guest` after 1 completed operation

#### Scenario: Unknown entity without creates
- **GIVEN** the workspace adds only `entities/light.nonexistent.yaml`
- **WHEN** the user pushes
- **THEN** push fails with `not_found` and writes nothing

#### Scenario: Managed entity removed in HA
- **GIVEN** `light.kitchen` is locked, its file is unchanged, and HA no longer has the entity
- **WHEN** the user pushes
- **THEN** it is skipped with `remote: "deleted"`, and other changes are written; with `--force` push fails with `conflict`

### Requirement: Push result
Push SHALL print one [row](#requirement-operation-rows) per write in order, and one per skipped item. A row SHALL have `restartRequired: true` when its item needs a restart to take effect, such as a component or package. Push SHALL NOT reload, check the configuration or restart HA.

#### Scenario: Component updated
- **WHEN** a push updates a custom component
- **THEN** its row has `restartRequired: true` and HA is not restarted

### Requirement: Status scope
Without `--unmanaged`, `hactl sync status [kind] [ids...] [--all]` SHALL compare the union of workspace paths and locked IDs against live HA, filtered before remote reads. It SHALL NOT write, invoke Git or discover unrelated HA items. Print a JSON array ordered by lock kind order then ID (ordinal), omitting unchanged items unless `--all`. Completed comparisons exit 0 even for conflicts. Invalid inputs or failed reads SHALL fail without partial stdout.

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

### Requirement: Status without SSH
When the context has no SSH target, `sync status` SHALL list items of kinds that need SSH with `remote: "unknown"` and `reason: "ssh_not_configured"` in their usual place, without `--all`, while other kinds are compared. Selecting such a kind explicitly SHALL fail `ssh_not_configured`.

#### Scenario: Workspace with packages but no SSH
- **GIVEN** a workspace with a package and a changed script, and a context without SSH
- **WHEN** running `sync status`
- **THEN** it reports the script's status and lists the package with `remote: "unknown"`, while `sync status package` fails `ssh_not_configured`

### Requirement: Status classification
Each status row SHALL contain `{ kind, id }` and the [change fields](#requirement-change-fields). Compare file forms to v1: exact package bytes, component manifests, otherwise canonical JSON. Report observed state, not permission to perform an operation. Tracked renames take precedence over other changes in HA.

#### Scenario: One side changed
- **WHEN** only one side differs from the last sync
- **THEN** the row has only `local` or only `remote`, even for protected records

#### Scenario: Both sides compared
- **WHEN** both sides differ from the last sync
- **THEN** the row has both fields, and `same: true` if they changed to the same content or are both gone

#### Scenario: Registry rename
- **WHEN** the stable registry ID resolves to a different entity ID
- **THEN** the old ID reports `remote: "renamed"` with `newId`, `local` if the file changed or is missing, and `occupied: true` if a file or lock entry exists at the destination, even if the old ID was reused

#### Scenario: Not a validation pass
- **WHEN** a new file targets an absent device
- **THEN** status reports `local: "added"` but push still cannot create the device

### Requirement: Pull preview
`sync pull --dry-run` SHALL print the same [rows](#requirement-operation-rows) as execution for the same targets and decisions, without changing HA, files, directories or lock. Rewriting only the first line of a file is an `update`. A rename blocked by its destination SHALL be a `skip` with `occupied: true`. Preserve targeted errors and respect `--force`.

#### Scenario: Actual effects, not just processed IDs
- **WHEN** previewing matching content with a stale header, matching content with only a stale lock, and an unchanged item
- **THEN** report `update` and `lock` for the first two and leave out the third

#### Scenario: First component pull
- **WHEN** previewing a targeted component not yet present locally
- **THEN** report `create` from manifest comparison without downloading the tree, making a directory or starting a lock

#### Scenario: Conflict parity
- **WHEN** a local edit prevents replacement
- **THEN** a preview without IDs reports `skip` with `local: "modified"`, a targeted preview fails `conflict`, and a forced preview shows the actual replacement if otherwise safe

### Requirement: Forget items
`sync forget <kind> <id>...` SHALL remove only those lock entries and their local files or component trees, never contacting HA, SSH, Git or the keychain. Require a valid workspace lock and tracked IDs. Check every ID before the first removal and name all refused items. Print a `forget` [row](#requirement-operation-rows) per ID. `--dry-run` SHALL perform the same checks without writing. Keep the version 1 lock even when empty.

#### Scenario: No longer managing an item
- **WHEN** forgetting a matching script
- **THEN** its file and lock entry are removed and the next push neither recreates nor deletes the script

#### Scenario: Several items
- **WHEN** forgetting three scripts of which one has local edits
- **THEN** it fails with `conflict` naming that script, and all three stay tracked

#### Scenario: Cancel a pending deletion
- **WHEN** forgetting a locked ID whose path is already absent
- **THEN** remove only the entry and report `local: "deleted"`; no lock fails `config_error` and an untracked ID fails `not_found` without touching its path

#### Scenario: Local edits
- **WHEN** a valid file or component manifest differs from its base
- **THEN** refuse with `conflict` unless `--force` accepts discarding it; malformed input, unsafe paths and invalid locks remain errors even with force

#### Scenario: Interrupted forget
- **WHEN** lock removal fails or the process stops between lock and path removal
- **THEN** the original path still exists; an interrupted forget never leaves a newly missing path with a live lock entry that could trigger HA deletion

### Requirement: One Energy snapshot
`sync pull energy`, `sync status energy` and `sync forget energy` SHALL target root `energy.yaml` without an ID. Record only `{ hash }` at `items.energy.preferences` in lock version 1. Reject other Energy lock IDs and unsafe paths. Use the same complete document semantics as `apply energy`, with existing preview, ownership and conflict rules. Unmanaged sections remain outside sync.

#### Scenario: Round trip
- **WHEN** pulling Energy then running status and pushing unchanged
- **THEN** the only Energy file is `energy.yaml`, status omits it and no preferences are written

#### Scenario: Remove a managed section
- **WHEN** a populated section is removed from a tracked document
- **THEN** preview shows its removal and push clears it; the resulting hash matches a document containing an explicit empty list

#### Scenario: No implicit reset
- **WHEN** a locked Energy file is missing while live preferences exist
- **THEN** even forced push fails `config_error` before writing and suggests restore or `sync forget energy`; forgetting leaves HA unchanged

#### Scenario: Existing file on upgrade
- **WHEN** an unlocked `energy.yaml` differs from configured preferences
- **THEN** status reports `added` for both sides and unforced push refuses the batch

### Requirement: Unmanaged inventory
`sync status [kind] --unmanaged` SHALL list live pull candidates absent from both workspace paths and lock entries, as rows with `remote: "added"` in status order. Exclude renamed locked entities by registry identity. Use the existing safe workspace directory even if empty. Do not write or invoke Git. Reject an ID with `usage_error` offline. Failed reads produce no partial list.

#### Scenario: Inventory before adoption
- **WHEN** running `sync status automation --unmanaged` in an empty directory
- **THEN** list discoverable stored automations, not YAML-only items, without creating a lock or changing what bare pull manages

#### Scenario: Do not rediscover renames or takeovers
- **WHEN** one live item has an unlocked file and another is a renamed locked entity
- **THEN** neither appears as unmanaged; ordinary status retains its existing classifications

### Requirement: Exact push target
With one kind and IDs, `sync push` SHALL plan and write only those items as one batch, using the shared [targets](#requirement-sync-targets). Resolve only their safe paths and lock entries before item reads. Fail `not_found` without HA access if neither file nor entry exists for an ID in a valid workspace.

#### Scenario: Unrelated work
- **GIVEN** a malformed dashboard file, an unrelated remote edit and an independent changed automation
- **WHEN** previewing and pushing only the automation by its ID
- **THEN** preview only that automation and update only its HA configuration and lock entry; do not parse or refresh the other items

#### Scenario: Dependency not selected
- **WHEN** a selected automation needs a new helper present only in the workspace
- **THEN** preview names the missing target and path, normal push fails `not_found` and neither resource is written

#### Scenario: Destructive selection
- **WHEN** targeting a missing locked file
- **THEN** preview its deletion or enforce the usual protected-kind refusal; never remove any unrelated item

#### Scenario: Scope does not bypass guards
- **WHEN** the selected live item conflicts, a workspace writer is active, the shared lock is invalid or the selected input drifts
- **THEN** enforce full push protections including the existing limits of `--force`

#### Scenario: Scope guidance
- **WHEN** reading `sync push --help`
- **THEN** show exact-item and singleton previews, warn about deletions and point to `check --workspace --references` for unchanged consumers outside the selection

### Requirement: Project workspace selection
All sync commands SHALL resolve `workspace` from the nearest `.hactl.json` at or above the caller, relative to that file's directory. Without that key use the caller's directory. Never merge projects, search for locks, or change context discovery or explicit command input paths. `HACTL_CONTEXT` overrides context only. A project file read for sync SHALL be validated even under that override.

#### Scenario: One project, multiple working directories
- **GIVEN** `/repo/.hactl.json` contains `{"workspace":"ha"}` and no nearer project file exists
- **WHEN** running pull, push, status or forget from `/repo`, `/repo/tools` or `/repo/ha`
- **THEN** each uses `/repo/ha` including its lock, writer guard, component trees, packages and `energy.yaml`; messages name paths like `scripts/evening.yaml` relative to that workspace

#### Scenario: Explicit dot versus omission
- **GIVEN** `/repo/.hactl.json` specifies `workspace` as `.` and the caller is `/repo/tools`
- **WHEN** running sync
- **THEN** the root is `/repo`; removing the key or adding `/repo/tools/.hactl.json` containing `{}` selects `/repo/tools` instead

#### Scenario: Environment selects a different context
- **GIVEN** a valid environment override and a project specifying both settings
- **WHEN** running sync status
- **THEN** compare the project's workspace against the environment-selected context; invalid project settings instead fail locally with `config_error`

#### Scenario: No implicit working directory change
- **WHEN** running `apply`, `flow submit` or another command with an explicit relative input path in a configured project
- **THEN** resolve it from the caller, even when the sync directory does not exist

#### Scenario: Switch without transferring ownership
- **GIVEN** a project switches from a populated workspace to an empty directory
- **WHEN** running `sync push --force`
- **THEN** fail as outside a workspace, without planning deletions from the old lock or modifying the old workspace

## ADDED Requirements

### Requirement: Change fields
A row SHALL have `local` when the workspace changed since the last sync and `remote` when HA did: `added` without a lock entry, `modified` or `deleted`. An entity renamed in HA has `remote: "renamed"` and `newId`. When both changes give the same content or both sides are gone, the row SHALL have `same: true`. An unchanged item SHALL have none of these fields.

#### Scenario: Changed in the workspace
- **WHEN** a locked script's file was edited and HA still has the last synced version
- **THEN** its row has `local: "modified"` and no `remote`

#### Scenario: Existing item without a lock entry
- **WHEN** a file without a lock entry has the ID of an item in HA
- **THEN** both fields are `added`, with `same: true` only if the content matches

### Requirement: Operation rows
Pull, push and forget SHALL print one JSON array in processing order, with the same rows for a preview and a run: `{ kind, id, operation }` plus the change fields. `operation` SHALL be `create`, `update`, `delete`, `rename`, `forget`, `lock` when only the lock entry changes, or `skip`. It describes the workspace for pull and HA for push. Items that need nothing SHALL be left out.

#### Scenario: Preview and run agree
- **WHEN** running a pull or push with `--dry-run` and then without, with no change in between
- **THEN** both list the same items with the same operations

#### Scenario: Nothing to do
- **WHEN** pulling a workspace that matches HA
- **THEN** it prints `[]`

### Requirement: Sync targets
Status, pull and push SHALL accept `[kind] [ids...]`. Without a kind they SHALL cover the whole workspace. A kind alone SHALL select its locked items, and for status and push also its files. Repeated IDs SHALL count once. Forget SHALL require a kind and IDs. Singletons take no ID. Unsupported kinds and invalid IDs SHALL fail with `usage_error` before connecting.

#### Scenario: One kind
- **WHEN** running `hactl sync pull automation` in a workspace that tracks two automations and a script
- **THEN** it refreshes the two automations and does not start tracking others

#### Scenario: Kind without tracked items
- **WHEN** running `hactl sync pull scene` without a locked scene
- **THEN** it fails with `not_found` and a hint to name the scenes to start tracking

#### Scenario: Several items
- **WHEN** pushing two named automations of which one conflicts
- **THEN** push names it and writes neither

### Requirement: Push sends local changes
Push SHALL send only items whose file was added, changed or deleted since the last sync. A locked item with an unchanged file that changed in HA SHALL get a `skip` row, keep its lock entry and not affect other items. `--force` SHALL write the file to HA instead, where the kind allows it. Help SHALL say that a push without `--force` can leave such differences.

#### Scenario: Unrelated change in HA
- **GIVEN** one script was edited in the workspace and another in the HA UI
- **WHEN** running `hactl sync push`
- **THEN** the first is written, and the second has a `skip` row with `remote: "modified"`

#### Scenario: Files must win
- **GIVEN** the same two scripts
- **WHEN** running `hactl sync push --force`
- **THEN** HA has the workspace version of both

### Requirement: Skipped items keep their references
When push deletes an item that a skipped item in HA still references, it SHALL fail with `not_found` naming the reference and write nothing, as for any other item in the plan. Other missing references of a skipped item SHALL NOT fail the push.

#### Scenario: Automation edited in Home Assistant
- **GIVEN** a helper's file was deleted, and an automation that uses the helper was edited only in the HA UI
- **WHEN** running `hactl sync push`
- **THEN** push fails naming the automation's reference and the helper still exists
