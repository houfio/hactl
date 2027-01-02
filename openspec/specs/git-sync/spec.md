# git-sync Specification

## Purpose

Lets agents and people keep Home Assistant configuration in a Git workspace: `hactl sync pull` and `hactl sync push` run `get` and `apply` over its files, with a committed lock file recording which items it manages.

## Requirements

### Requirement: Workspace layout
The resolved workspace SHALL hold `<id>.yaml` files in `packages`, `floors`, `labels`, `areas`, `automations`, `scripts`, `scenes`, `helpers` (`<domain>.<id>`), `devices`, `entities` and `dashboards` (`<url-path>`), or `custom_components/<domain>/` trees, each holding what `hactl apply` accepts for the kind. Other files in those folders, symlinks and invalid IDs SHALL fail with `config_error` before contacting HA.

#### Scenario: Wrong extension
- **WHEN** the workspace holds `automations/evening.json`
- **THEN** sync fails with `config_error` naming the file, without contacting HA

#### Scenario: Unrelated files
- **WHEN** the workspace also holds `README.md` and `.git/`
- **THEN** sync ignores them

#### Scenario: Invalid entity file name
- **WHEN** the workspace holds `entities/kitchen.yaml`, which is not an entity ID in `<domain>.<id>` form
- **THEN** sync fails with `config_error` naming the file, without contacting HA

### Requirement: Lock file
`hactl-lock.json` SHALL hold `version: 1` and `items` mapping apply kind and managed ID to `{ hash }`, plus registry `id` for entities. Use SHA-256 of the last pulled or verified file form (component: sorted manifest; package: exact bytes; otherwise canonical JSON). Any other shape, version or entry field SHALL fail with `config_error`. Rewrite the lock after pulls and verified push operations.

#### Scenario: Stop managing an automation
- **GIVEN** `evening_lights` is in the lock and its file exists
- **WHEN** the user removes it from the lock and deletes its file
- **THEN** `hactl sync push` neither changes nor deletes `evening_lights` in HA

#### Scenario: Old ID-list lock
- **GIVEN** `hactl-lock.json` maps `automation` to an array of IDs
- **WHEN** the user runs any sync command
- **THEN** it fails with `config_error` naming the lock, without contacting HA

#### Scenario: Lock without a version
- **GIVEN** `hactl-lock.json` maps kinds to items directly, without `version` and `items`
- **WHEN** the user runs any sync command
- **THEN** it fails with `config_error` naming the lock, without contacting HA

#### Scenario: Lock from a newer hactl
- **GIVEN** `hactl-lock.json` holds `version: 2`
- **WHEN** the user runs any sync command
- **THEN** it fails with `config_error` naming the unsupported version, without contacting HA

#### Scenario: Start managing an entity's metadata
- **GIVEN** HA has entity `light.kitchen` with aliases set in the UI
- **WHEN** running `hactl sync pull entity light.kitchen`
- **THEN** `entities/light.kitchen.yaml` holds its metadata as `hactl apply entity` accepts it, the lock lists it under `entity` with its hash and internal registry ID, and no other entity is pulled

### Requirement: Workspace without a lock
The resolved directory without `hactl-lock.json` SHALL NOT count as a workspace: `hactl sync pull` without arguments, and `hactl sync push` when no kind folder holds an item either, SHALL fail with `config_error` and a hint to start one with `hactl sync pull <kind> <id>`, without contacting HA or writing anything. A targeted pull, or a push with item files and a [named context](#requirement-workspace-context), SHALL start the workspace and create the lock.

#### Scenario: Bare pull outside a workspace
- **GIVEN** the resolved directory has no `hactl-lock.json`
- **WHEN** running `hactl sync pull`
- **THEN** it fails with `config_error` and a hint to start a workspace with `hactl sync pull <kind> <id>`, without contacting HA, and no lock is created

#### Scenario: Push outside a workspace
- **GIVEN** the resolved directory has no `hactl-lock.json` and no item files
- **WHEN** running `hactl sync push`
- **THEN** it fails with `config_error` and the same hint, without contacting HA

### Requirement: Registry files describe the whole record
Registry files SHALL use the complete managed document rules of `apply`, including required fields and defaults. An entity file holding `entityId` SHALL fail with `config_error` before contacting HA, hinting to rename the entity in HA or with `hactl apply entity` and then pull.

#### Scenario: Remove a line to clear a field
- **GIVEN** locked `entities/light.kitchen.yaml` holds `name: Ceiling` and matches HA
- **WHEN** the user deletes the `name` line and pushes
- **THEN** the entity's name in HA is cleared, so it shows its default name

#### Scenario: Pulled files push back unchanged
- **GIVEN** an area, floor, label, device and entity were just pulled
- **WHEN** the user pushes without edits
- **THEN** nothing is written

#### Scenario: Rename in a workspace file
- **WHEN** `entities/light.lamp.yaml` holds `entityId: light.reading_lamp` and the user pushes
- **THEN** push fails with `config_error` naming the file and hinting to rename in HA and pull, without contacting HA

### Requirement: Pull one item
`hactl sync pull <kind> <id>` SHALL write the live item in its file form to its workspace path (for a component, mirroring the live tree) and record its lock hash. It SHALL NOT change HA or invoke Git. An item `hactl get` cannot read in file form, such as a YAML-defined automation, SHALL fail as `get` does and write nothing. An existing file with local edits SHALL fail with `conflict` and stay unchanged unless `--force` is given.

#### Scenario: Start managing a UI automation
- **GIVEN** automation `evening_lights` was created in the HA UI
- **WHEN** running `hactl sync pull automation evening_lights`
- **THEN** `automations/evening_lights.yaml` holds its config and the lock lists `evening_lights` with its hash

#### Scenario: Targeted pull over local edits
- **GIVEN** a locked script's file was edited locally and the script was also changed in the HA UI
- **WHEN** running `hactl sync pull script <id>`
- **THEN** it fails with `conflict` naming the file, and the file and lock are unchanged

#### Scenario: Forced pull
- **GIVEN** the same script and file
- **WHEN** running `hactl sync pull script <id> --force`
- **THEN** the file holds HA's version and the lock records its hash

### Requirement: Pull several items
`hactl sync pull <kind> <id>...` SHALL pull each unique ID of one kind in the given order over one connection. With several IDs it SHALL check all of them before writing; if any is missing or refused, it SHALL name every such item and write nothing. A mix of failures SHALL report `conflict` if any item conflicts, otherwise `not_found`.

#### Scenario: One refused item
- **GIVEN** two of three requested entities can be pulled and the third has local edits
- **WHEN** pulling all three without `--force`, with or without `--dry-run`
- **THEN** it fails with `conflict` naming the edited item, and no file or lock entry changes

#### Scenario: Failed read
- **WHEN** reading one of three items fails
- **THEN** the pull fails without writing any of them, and repeating the command can complete all three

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

### Requirement: Pull leaves matching files untouched
When a workspace file already matches the live item, pull SHALL NOT rewrite it, so its bytes, comments and formatting stay as they are, and SHALL record the live hash in the lock. The only exception is the first line of a file whose kind defines a header, as "Header refresh on matching files" describes.

#### Scenario: Comment survives a pull
- **GIVEN** `automations/evening_lights.yaml` matches HA and holds a comment
- **WHEN** running `hactl sync pull`
- **THEN** the file is byte-for-byte unchanged

#### Scenario: hactl line in a kind without a header
- **GIVEN** `automations/evening_lights.yaml` matches HA and starts with `# hactl: notes`
- **WHEN** running `hactl sync pull`
- **THEN** the file is byte-for-byte unchanged

### Requirement: Generated header line
For kinds that define a header, every file `sync pull` writes SHALL start with one line `# hactl: <text>` describing the live item, unless the kind has no text for that item. The text SHALL be a single line: control characters become spaces, runs of whitespace collapse to one and the ends are trimmed. Kinds without a header SHALL get no such line. The header SHALL NOT affect the file form, the lock hash or push.

#### Scenario: Pulled device file starts with its header
- **GIVEN** HA has a device with manufacturer `Acme`, model `X1 Lamp`, name `Desk lamp` and identifiers from `zha`
- **WHEN** running `hactl sync pull device <id>`
- **THEN** the first line of `devices/<id>.yaml` is `# hactl: Acme X1 Lamp, Desk lamp (zha)` and the lock hash equals the hash of the file form without it

#### Scenario: Kind without a header
- **WHEN** running `hactl sync pull automation evening_lights`
- **THEN** `automations/evening_lights.yaml` has no `# hactl:` line

#### Scenario: Header text with a line break
- **GIVEN** a device whose name holds a newline
- **WHEN** the user pulls it
- **THEN** the header is one line with the newline replaced by a space

#### Scenario: Push ignores the header
- **GIVEN** a locked device file whose `# hactl:` line was edited by hand and whose fields match HA
- **WHEN** running `hactl sync push`
- **THEN** the device is a noop

### Requirement: Device header text
The device header text SHALL be built from the live device, leaving out each missing part: manufacturer and model joined by a space, then a comma and HA's own device name (not the user-set name), then the sorted integration domains of its identifiers in parentheses, joined by `, `. A device with neither manufacturer, model nor HA name SHALL get no header.

#### Scenario: User-renamed device
- **GIVEN** a device with HA name `Desk lamp` that the user renamed to `Reading light`
- **WHEN** the user pulls it
- **THEN** the header shows `Desk lamp` and the file's `name` is `Reading light`

#### Scenario: Missing parts
- **GIVEN** a device with HA name `Backup` and no manufacturer, model or identifiers
- **WHEN** the user pulls it
- **THEN** the header is `# hactl: Backup`

#### Scenario: Nothing to describe
- **GIVEN** a device without manufacturer, model and HA name
- **WHEN** the user pulls it
- **THEN** its file has no `# hactl:` line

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

### Requirement: Local edits
An existing file SHALL count as locally edited if it differs from HA and either lacks a lock entry or differs from its lock hash. Compare file-form content, ignoring formatting and comments.

#### Scenario: Reformatted file
- **GIVEN** a locked file was only re-indented and given comments
- **WHEN** running `hactl sync pull` after the item changed in HA
- **THEN** the file is replaced with HA's version and not skipped

### Requirement: Pulled YAML is unambiguous
Except for verbatim package source, every YAML file `sync pull` writes SHALL quote each string scalar, value or key, that a YAML 1.1 or YAML 1.2 parser would resolve to anything other than that string, such as a number, boolean, null or date. Parsing the file with either version SHALL give the live item's file form.

#### Scenario: Sexagesimal-looking string
- **GIVEN** a live automation has `offset: "0:00:00"`
- **WHEN** running `hactl sync pull automation <id>`
- **THEN** the file holds `offset: "0:00:00"`, which a YAML 1.1 parser reads as a string

#### Scenario: YAML 1.1 boolean word
- **GIVEN** a live automation compares a state to the string `on`
- **WHEN** the user pulls it
- **THEN** the file holds `"on"` quoted

#### Scenario: YAML 1.2-only number form
- **GIVEN** a live helper holds the string `0o12`
- **WHEN** the user pulls it
- **THEN** the file holds `"0o12"` quoted

#### Scenario: Unambiguous values stay plain
- **GIVEN** a live script holds the string `kitchen`, the number `12` and the boolean `true`
- **WHEN** the user pulls it
- **THEN** they are written as `kitchen`, `12` and `true` without quotes

### Requirement: Push operations
`hactl sync push` SHALL plan one `hactl apply` per item in scope, subject to kind protections and conflict checks:

| File | Locked | Plan |
| --- | --- | --- |
| Changed | Yes | Update; recreation requires conflict resolution |
| Unchanged | Yes | Skip if HA changed, otherwise nothing |
| Present | No | Create if absent, adopt if equal, otherwise a conflict |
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
`sync push --dry-run` SHALL extend its [rows](#requirement-operation-rows) with the details of [apply previews](../apply/spec.md#requirement-dry-run-preview) and change nothing. Mark what a run with the same options would refuse with `conflict: true`. Report pending references in `deferred`, shaped like `issues` plus `reason: "entity_registration"`. Include a `noop` for an unchanged item only when it has deferred checks, issues or [warnings](#requirement-problems-in-unchanged-files).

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

### Requirement: Push checks before writing
Before its first write, push SHALL parse every selected file and run all available `apply` checks (config validation, references, YAML-defined collisions, dashboard paths, component removal blocked by an integration entry). Use only providers in the selected plan to adjust live targets. Preflight failures SHALL stop push before writing anything. `--allow-unknown-refs` SHALL apply only to missing references, never failed reads.

#### Scenario: Automation uses a new helper
- **GIVEN** the workspace adds `helpers/input_boolean.guest_mode.yaml` and an automation referencing `input_boolean.guest_mode`
- **WHEN** the user pushes
- **THEN** defer the missing reference, create and verify the helper, and confirm the exact entity exists before writing the automation

#### Scenario: Unknown reference
- **WHEN** one of three changed automations references `light.nonexistent`
- **THEN** push fails with `not_found` naming it and writes nothing

#### Scenario: Invalid automation
- **GIVEN** the workspace changes two helpers and an automation that HA's validator rejects
- **WHEN** the user pushes
- **THEN** push fails with `config_invalid` naming the automation's first problem, writes nothing and leaves the lock unchanged

### Requirement: Problems in unchanged files
Missing references and validation errors in a file whose content already matches HA SHALL NOT block a push. Its row SHALL list them in `warnings`, as `{ path, target }` or `{ path, message }`, in the preview and the run. References to something the push deletes SHALL still block.

#### Scenario: Entity renamed in HA
- **GIVEN** an entity was renamed in HA and an unchanged automation still uses its old ID
- **WHEN** the user edits an area and pushes the whole workspace
- **THEN** the area is updated and the automation has a `noop` row with the old ID in `warnings`

#### Scenario: The push creates what was missing
- **WHEN** an unchanged automation misses a helper that the push creates
- **THEN** the preview lists it in `deferred`, and the run warns only if it is still missing afterwards

#### Scenario: The file is edited
- **WHEN** that automation is then edited without correcting the ID
- **THEN** push fails with `not_found` and writes nothing

### Requirement: Push references to items it creates or deletes
Push SHALL recognize selected area, floor and label IDs and direct script services, never infer runtime IDs from storage keys, and treat confirmed removals as missing. Defer an unresolved entity only if no alternative resolves it and an earlier creation can register its domain. Never defer removals. Check deferred IDs against fresh HA states and registry data before each consumer.

#### Scenario: Independent provider of the same kind
- **WHEN** a new script references only live entities and another needs a missing script entity
- **THEN** plan the independent script first regardless of filenames; mutually unresolved peers alone cannot justify deferral

#### Scenario: Different runtime ID
- **WHEN** a helper is verified but the required entity is still missing and no missing-reference override was given
- **THEN** stop with `not_found` before writing the consumer and preserve the verified helper's checkpoint

#### Scenario: Entity moves into a new area
- **GIVEN** the workspace adds `areas/office.yaml` and changes `entities/light.desk.yaml` to `area: office`
- **WHEN** the user pushes
- **THEN** the reference check passes, the area is created before the entity is updated, and both are verified

#### Scenario: Reference to an area the push deletes
- **GIVEN** `office` is a locked area whose file was deleted, and `entities/light.desk.yaml` still has `area: office`
- **WHEN** the user pushes
- **THEN** push fails with `not_found` naming the reference and writes nothing

#### Scenario: Reference to a helper the push deletes
- **GIVEN** `input_boolean.guest_mode` is a locked helper whose file was deleted, and a managed automation still references it
- **WHEN** the user pushes
- **THEN** push fails with `not_found` naming the reference and writes nothing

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

### Requirement: Push order and progress
Push SHALL create and update floors, then labels, areas, helpers, scripts, scenes, automations, devices, entities, dashboards, Energy preferences, components and packages, then delete in reverse order. Each operation SHALL be a verified write, and the lock SHALL be rewritten after each verified operation. Push SHALL stop at the first failure, naming the failed item and the number of completed operations; later operations are not attempted.

#### Scenario: Failure halfway
- **GIVEN** a push with three creates whose second is refused by HA
- **WHEN** the user pushes
- **THEN** the first item is created and locked, push fails naming the second, and the third is not attempted

#### Scenario: Registry items around the configs
- **GIVEN** the workspace adds a floor, a label, an area on that floor with that label, a helper and the helper's entity file assigning it to the area
- **WHEN** the user pushes
- **THEN** they are written in the order floor, label, area, helper, entity

### Requirement: Push stops at IDs Home Assistant assigns
When HA creates an area, floor or label under another ID than its file name, push SHALL stop with `ha_error` naming both IDs, hinting to rename the file and the references to it and push again, and SHALL leave the workspace and the lock entry for that file unchanged.

#### Scenario: Area created under another ID
- **GIVEN** the workspace adds `areas/guest.yaml` with `name: Guest Room`, which HA turns into `guest_room`
- **WHEN** the user pushes
- **THEN** the area exists as `guest_room`, push fails with `ha_error` naming `guest` and `guest_room` before any later operation, and `areas/guest.yaml` and the lock are unchanged

#### Scenario: Pushing again after renaming the file
- **GIVEN** the push in "Area created under another ID" stopped, and the user renamed the file to `areas/guest_room.yaml` and updated references
- **WHEN** the user pushes again
- **THEN** push takes over `guest_room` as a no-op, locks it, and writes the remaining operations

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

### Requirement: Entities and devices are never deleted
A locked entity or device without a file SHALL fail push before writing with `config_error`, hinting to restore the file or remove the ID from the lock. When HA no longer has the item, push SHALL only drop its lock entry.

#### Scenario: Entity file deleted
- **GIVEN** `light.kitchen` is locked and HA has it, and its file was deleted
- **WHEN** the user pushes
- **THEN** push fails with `config_error` naming it and hinting to remove it from the lock, and writes nothing

#### Scenario: Device gone on both sides
- **GIVEN** device `0123abcd` is locked, its file was deleted, and HA no longer has it
- **WHEN** the user pushes
- **THEN** its lock entry is dropped and nothing is written to HA

### Requirement: Push result
Push SHALL print one [row](#requirement-operation-rows) per write in order, and one per skipped item. A row SHALL have `restartRequired: true` when its item needs a restart to take effect, such as a component or package. Push SHALL NOT reload, check the configuration or restart HA.

#### Scenario: Component updated
- **WHEN** a push updates a custom component
- **THEN** its row has `restartRequired: true` and HA is not restarted

### Requirement: Sync help
`hactl sync --help` SHALL explain lock hashes, push and pull conflicts or skips, recovery with `sync pull`, `git diff` or `--force`, and recommend `sync push --dry-run` and a committed project `.hactl.json` for context and optional workspace selection. Sync and context help SHALL explain both project settings without relying on external documentation.

#### Scenario: Help explains conflicts
- **WHEN** running `hactl sync --help`
- **THEN** it describes the lock hashes, `conflict`, `--force` and the committed `.hactl.json`

#### Scenario: Discover setup from help
- **WHEN** reading sync, context and project selection help offline
- **THEN** users can find a `{"workspace":"ha"}` example, nearest-file precedence, safe relative paths, omission versus `.`, first pull and preview, workspace-relative results, lock location and how to change context without replacing the workspace

### Requirement: Device file help
Sync help SHALL say that device files only apply to the instance they came from, that device IDs can change when an integration is added again, and what push and pull then do.

#### Scenario: Device added again
- **WHEN** running `hactl sync --help`
- **THEN** it says that push fails with `conflict` while a locked device is gone, and that a plain pull removes its unedited file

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

### Requirement: Workspace writer exclusion
Mutating sync commands SHALL exclude each other in the same workspace before planning through the last checkpoint. A busy guard SHALL fail with `conflict`, never overridden by `--force`. Status and previews SHALL NOT create or remove a guard and SHALL refuse an observed active writer. Independent workspaces SHALL NOT block each other.

#### Scenario: Second writer
- **WHEN** a second process tries to forget an item during push
- **THEN** it fails before side effects; the first process releases its guard on normal exit or handled failure

### Requirement: Guard of a stopped writer
A guard whose process no longer runs on this machine SHALL block nothing, and the next writer SHALL replace it. A guard from another machine or of unknown origin SHALL count as busy, with recovery guidance.

#### Scenario: Interrupted writer
- **GIVEN** a push was killed after writing some items
- **WHEN** running `sync status` and then `sync push` on the same machine
- **THEN** both work without manual cleanup and the push finishes the remaining items

#### Scenario: Several writers after an interruption
- **WHEN** several processes find the guard of a stopped writer at once
- **THEN** at most one writes at a time and the others fail with `conflict` or follow it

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

### Requirement: Source package sync
`sync pull package <id>` SHALL store original bytes at `packages/<id>.yaml` without a header. Status, push, pull and offline forget SHALL use the same bytes and v1 `{ hash }` base. Validate the whole batch before writing; never predict entities from packages. Missing tracked source means deletion on push subject to normal drift checks. Only checkpoint verified changes.

#### Scenario: Changed remote package
- **WHEN** only remote formatting changed since pull and local source was edited
- **THEN** push reports a conflict and preserves the file and lock without force

#### Scenario: Deployment and repeat
- **WHEN** a new package is pushed and then the unchanged workspace is pushed again
- **THEN** the first push verifies the file and reports restart required; the second has no operations or restart requirement

### Requirement: Project workspace selection
All sync commands SHALL resolve `workspace` from the nearest `.hactl.json` at or above the caller, relative to that file's directory. Without that key use the caller's directory. Never merge projects, search for locks, or change context discovery or explicit command input paths. A project file read for sync SHALL be validated even when `HACTL_CONTEXT` is set.

#### Scenario: One project, multiple working directories
- **GIVEN** `/repo/.hactl.json` contains `{"workspace":"ha"}` and no nearer project file exists
- **WHEN** running pull, push, status or forget from `/repo`, `/repo/tools` or `/repo/ha`
- **THEN** each uses `/repo/ha` including its lock, writer guard, component trees, packages and `energy.yaml`; messages name paths like `scripts/evening.yaml` relative to that workspace

#### Scenario: Explicit dot versus omission
- **GIVEN** `/repo/.hactl.json` specifies `workspace` as `.` and the caller is `/repo/tools`
- **WHEN** running sync
- **THEN** the root is `/repo`; removing the key or adding `/repo/tools/.hactl.json` containing `{}` selects `/repo/tools` instead

#### Scenario: No implicit working directory change
- **WHEN** running `apply`, `flow submit` or another command with an explicit relative input path in a configured project
- **THEN** resolve it from the caller, even when the sync directory does not exist

#### Scenario: Switch without transferring ownership
- **GIVEN** a project switches from a populated workspace to an empty directory
- **WHEN** running `sync push --force`
- **THEN** fail as outside a workspace, without planning deletions from the old lock or modifying the old workspace

### Requirement: Workspace context
A workspace SHALL belong to the `context` in the `.hactl.json` that applies to the caller. Sync commands that read HA and `check --workspace` SHALL fail with `config_error` before resolving credentials when it names none or another context is selected, also with `--force` or `--dry-run`. The error SHALL name both contexts or how to choose one. Commands that only read local files, such as `forget`, SHALL work under any context.

#### Scenario: Wrong instance selected
- **GIVEN** a workspace pulled from `home-a`, whose items do not exist in `home-b`
- **WHEN** running `sync pull`, `sync push --force` or `sync status` with `HACTL_CONTEXT=home-b`
- **THEN** each fails with `config_error` naming both contexts, without contacting HA or changing a file

#### Scenario: Workspace without a context
- **GIVEN** a folder with `hactl-lock.json` or item files and no named context
- **WHEN** running a sync command that reads HA
- **THEN** it fails with `config_error` and points to `hactl context use <name> --project`, after which the command works

### Requirement: Keeping the workspace context
`hactl context use <name> --project` SHALL fail with `config_error` and write nothing when it would give a workspace with a lock another context, naming the current one and the file to edit for a deliberate move. Other folders in the project SHALL still accept their own selection.

#### Scenario: Select another context inside a workspace
- **GIVEN** `/repo/.hactl.json` contains `{"workspace":"ha","context":"home-a"}` and `/repo/ha` holds a lock
- **WHEN** running `hactl context use home-b --project` in `/repo` or `/repo/ha`
- **THEN** it fails naming `home-a` and `/repo/.hactl.json`; in `/repo/tools` it succeeds and the workspace keeps `home-a`

### Requirement: Naming the workspace context
Without a lock and a named context, a targeted pull and `sync status --unmanaged` SHALL use the selected context. Before creating the lock, that pull SHALL add the context to the project file that applies, keeping its other settings, or to a new one in the workspace. A preview, or a pull that writes nothing, SHALL leave it out.

#### Scenario: First pull
- **GIVEN** `/repo/.hactl.json` contains `{"workspace":"ha"}` and `home-a` is selected globally
- **WHEN** pulling the first item
- **THEN** the project file holds both `workspace` and `"context": "home-a"`, and a later global selection of `home-b` does not change which instance sync uses

### Requirement: Workspace path safety and initialization
`workspace` SHALL be `.` or a nonblank relative directory path beneath the project. Reject absolute, drive-qualified, home-relative and parent-traversing paths. Sync SHALL reject symlinks and non-directories in the configured path before HA access or writes. Fail with `config_error` naming the problematic setting or path, never fall back, even with `--force`. Only a targeted pull may initialize a missing root.

#### Scenario: Safe nested path
- **GIVEN** `workspace` is `./config/ha` and the directory is absent
- **WHEN** previewing a targeted pull of an available item, then executing it
- **THEN** preview reports `create` without creating directories, guard or lock; execution creates the missing directories, item and v1 lock under the configured root

#### Scenario: Missing directory for other operations
- **WHEN** running bare pull, push, status or forget, including previews, with a missing configured directory
- **THEN** fail locally with `config_error` and targeted pull guidance, creating nothing

#### Scenario: Reject redirects
- **WHEN** the path is empty, `/tmp/ha`, `C:\ha`, `~/ha`, `tools/../ha`, or traverses a symlink or regular file
- **THEN** fail before accessing HA or writing files, including on first pull

#### Scenario: Concurrent access from different directories
- **GIVEN** a writer holds the configured workspace guard
- **WHEN** another caller in a sibling directory resolves the same workspace
- **THEN** the second sync fails with `conflict` under the normal writer exclusion rules

### Requirement: Contextual pull help
`hactl sync pull <kind> --help` SHALL work offline without an ID for every syncable kind. The page SHALL show a targeted invocation, ID source, prerequisites, workspace path, representation, lock effects, conflict handling, result fields and the consequences of pushing the exported item. General pull help SHALL advertise these pages and list supported kinds.

#### Scenario: Export entity metadata
- **WHEN** running `hactl sync pull entity --help`
- **THEN** the page identifies the entity ID, registry requirement, YAML path, rename tracking and the full-record semantics of push, including omitted fields and the ban on creating or deleting entities

#### Scenario: Mirror a component
- **WHEN** running `hactl sync pull component --help`
- **THEN** the page explains SSH, domain lookup and the mirrored directory, not a YAML file, and warns about omitted files

#### Scenario: Unsupported pull kind
- **WHEN** running `hactl sync pull integration --help` or requests an unknown kind
- **THEN** stdout is empty, stderr names the rejected kind with `usage_error` and directs the user to `hactl sync pull --help`, and the shell exit status is 252

### Requirement: Recover from a pull conflict
Pull help and conflict hints SHALL distinguish preserving edits from replacing them. They SHALL NOT imply that a Git commit resets the workspace comparison or that force resolves an occupied rename destination.

#### Scenario: Edited file
- **WHEN** a targeted pull refuses a local edit
- **THEN** the hint explains how to save the edit outside the workspace and retry, and warns that `--force` can discard edits

#### Scenario: Occupied rename destination
- **WHEN** an entity rename is blocked by a destination file or lock entry
- **THEN** the hint directs the user to inspect and resolve the destination before retrying and does not recommend forcing the pull

### Requirement: Sync decisions and recovery
Offline sync help SHALL distinguish observed drift from planned actions, show previews before mutations and explain ownership, force limits and interrupted-operation recovery. Conflict hints SHALL identify the item and safe next step, distinguishing changes on both sides, untracked items and stale plans. Help SHALL NOT imply that previews reserve resources or that forced pushes affect only one file.

#### Scenario: Item that is not tracked yet
- **WHEN** a push would overwrite a different unlocked item
- **THEN** the diagnostic identifies an untracked live ID, points to `sync push --dry-run` and shows how to force that one item in either direction

#### Scenario: Forget safely
- **WHEN** running `hactl sync forget --help` without configuration
- **THEN** it shows the preview first, explains offline removal of the path and entry, warns that formatting, comments and ignored component files can be lost, and recommends moving wanted files outside managed folders first

#### Scenario: Compare before pulling
- **WHEN** reading sync help
- **THEN** it explains that ordinary status compares files and lock entries while `--unmanaged` explicitly discovers additional HA items, and directs users to `sync pull --dry-run` for local effects including skipped edits

### Requirement: Unmanaged inventory
`sync status [kind] --unmanaged` SHALL list live pull candidates absent from both workspace paths and lock entries, as rows with `remote: "added"` in status order. Exclude renamed locked entities by registry identity. Use the existing safe workspace directory even if empty. Do not write or invoke Git. Reject an ID with `usage_error` offline. Failed reads produce no partial list.

#### Scenario: Inventory before adoption
- **WHEN** running `sync status automation --unmanaged` in an empty directory
- **THEN** list discoverable stored automations, not YAML-only items, without creating a lock or changing what bare pull manages

#### Scenario: Do not rediscover renames or untracked files
- **WHEN** one live item has an unlocked file and another is a renamed locked entity
- **THEN** neither appears as unmanaged; ordinary status retains its existing classifications

### Requirement: Customised registry items
Unmanaged entity and device rows SHALL add `fields`: the managed fields holding a value a user can set, in file order. HA-owned hiding and disabling SHALL NOT count. Without `--all`, omit rows with no such field; with it, list them with empty `fields`. Rows of other kinds SHALL have no `fields` and always be listed. Help SHALL say that a device area can come from an integration.

#### Scenario: Find what a user changed
- **GIVEN** one entity disabled by a user, one disabled by its integration and one with only aliases
- **WHEN** running `hactl sync status entity --unmanaged`
- **THEN** list the first with `fields: ["disabled"]` and the third with `fields: ["aliases"]`, and omit the second unless `--all` is given

### Requirement: Inventory coverage
Unfiltered unmanaged status SHALL enumerate API-backed sync kinds only. Explicit kind selection SHALL restrict reads to that kind and use its normal prerequisites, including SSH for package or component. Only list items with a readable pull representation; absent singleton preferences are not candidates. Help SHALL explain coverage and targeted pull previews.

#### Scenario: No implicit SSH
- **WHEN** no SSH target is configured
- **THEN** unfiltered discovery avoids SSH and `sync status package --unmanaged` fails `ssh_not_configured`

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

### Requirement: Selected deployment impact
`sync push [kind] [id] --dry-run --references` SHALL append `impact` to deletion rows using [projected evidence](../discovery/spec.md#requirement-projected-reference-evidence). Start from deployed consumers. Substitute selected creates and updates, omit selected deletions and retain deployed versions of all unselected consumers. Never parse unrelated workspace files for a targeted preview. Findings do not change preflight, selection or write refusal rules.

#### Scenario: Unpushed fix
- **GIVEN** a deployed script uses a helper and a local edit removes that use
- **WHEN** previewing just the helper deletion with `--references`
- **THEN** report the deployed script reference even if the whole workspace passes validation

#### Scenario: Coordinated change
- **WHEN** the plan also updates that script to remove the use or deletes the script
- **THEN** omit its former reference; include any use introduced in another selected document

#### Scenario: Isolated selection
- **WHEN** an unselected file is malformed or an unselected local creation mentions the target
- **THEN** neither file affects the targeted projection; an unselected local deletion still leaves its deployed consumer in scope

### Requirement: Impact preview boundaries
The option SHALL require `--dry-run` offline. Preserve the preview array, conflicts, validation findings, stale-plan checks and read-only guarantees. Share one deployed evidence scan across all deletions; skip it without the option or without deletions. Abort required read failures without partial output. Help SHALL contrast the selected projection with whole-workspace validation and document admin access, SSH and incomplete coverage.

#### Scenario: Several removals
- **WHEN** the preview contains two removals and an unrelated update
- **THEN** read each deployed consumer at most once for the impact scan, attribute matches to the relevant removal rows and leave the update shape unchanged

#### Scenario: Failed scan
- **WHEN** a required deployed read fails after some matches were collected
- **THEN** return the underlying diagnostic, no stdout and no HA, workspace or lock changes

### Requirement: Bounded inspection reads
During one ordinary `sync status`, `check --workspace` or `sync push` preflight, hactl SHALL request each required full registry list, shared dashboard inventory and dashboard recovery-mode configuration at most once per identical query. Do not fetch an inventory solely to share it. Distinct bodies, extended records, validation inputs and filtered queries are not interchangeable. Required read errors still abort without partial results.

#### Scenario: Many items in one registry
- **WHEN** inspecting multiple managed devices and areas, including references to the same inventories
- **THEN** request each required list once and preserve individual item results, sorted output and conflict decisions

#### Scenario: Separate dashboard bodies
- **WHEN** two stored dashboards have different configurations
- **THEN** inspect both bodies independently while sharing the list and recovery-mode check; a failed required body read does not become a missing dashboard

#### Scenario: Scope isolation
- **WHEN** inspecting one selected item without impact analysis
- **THEN** do not enumerate unrelated inventories, read package configuration or open SSH unless needed for that item

### Requirement: Grouped item reads
`sync pull`, `sync status` and push preflight SHALL read several entities in one request and other items at most eight at a time, except over SSH, where items are read one by one. Results, their order and the reported first failure SHALL be the same as when reading one by one. A pull SHALL read each item once and SHALL NOT overwrite a file edited after the command started, even with `--force`.

#### Scenario: Many entities
- **WHEN** pulling, checking the status of or previewing a push of 200 entities
- **THEN** their records come from one request

#### Scenario: Two failing items
- **WHEN** two items cannot be read and the later one fails first
- **THEN** the command names the earlier one

### Requirement: Inspection freshness boundaries
Inspection results SHALL NOT cross command invocations or substitute for [stale-plan checks](#requirement-stale-plans), post-create resolution or write verification. No persistent state may be required to share inspection reads.

#### Scenario: Write accepted without the expected result
- **WHEN** HA acknowledges a write but fresh read-back differs from the requested state
- **THEN** fail verification without advancing the failed item's lock, even when inspection already read the registry

#### Scenario: Registration after preflight
- **WHEN** a provider creates an entity that was absent during inspection
- **THEN** deferred processing sees the new registration rather than reusing the earlier absence

### Requirement: Bounded package discovery
For a supported configured layout with N package files, a successful deployed reference scan SHALL use at most N + 2 SSH invocations for package discovery and content reads. Preserve existing layout, path, file type, size and change checks. Reuse of layout information MUST NOT authorize a read after the configuration changes.

#### Scenario: Layout changes after listing
- **WHEN** the configuration changes between listing packages and reading a selected file
- **THEN** abort the scan without returning partial matches, following a replacement include or resolving secrets

#### Scenario: Unavailable sources
- **WHEN** SSH is not configured or a package layout is unsupported
- **THEN** retain the existing [reference source selection](../discovery/spec.md#requirement-reference-source-selection) coverage rules, distinguishing omissions from failed reads

### Requirement: Change fields
A row SHALL have `local` when the workspace changed since the last sync and `remote` when HA did: `added` without a lock entry, `modified` or `deleted`. An entity renamed in HA has `remote: "renamed"` and `newId`. When both changes give the same content or both sides are gone, the row SHALL have `same: true`. An unchanged item SHALL have none of these fields.

#### Scenario: Changed in the workspace
- **WHEN** a locked script's file was edited and HA still has the last synced version
- **THEN** its row has `local: "modified"` and no `remote`

#### Scenario: Existing item without a lock entry
- **WHEN** a file without a lock entry has the ID of an item in HA
- **THEN** both fields are `added`, with `same: true` only if the content matches

### Requirement: Operation rows
Pull, push and forget SHALL print one JSON array in processing order, with the same rows for a preview and a run: `{ kind, id, operation }` plus the change fields. `operation` SHALL be `create`, `update`, `delete`, `rename`, `forget`, `lock` when only the lock entry changes, or `skip`. It describes the workspace for pull and HA for push. Items that need nothing SHALL be left out, except a `noop` with warnings.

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

### Requirement: Complete registry files
Every area, floor, label, entity and device file that pull writes SHALL contain all managed fields in a fixed order, with `null` for an unset value, `[]` for an empty list and `false` for a flag that is off. Defaults SHALL mean the same as leaving the field out and SHALL NOT change the lock hash. A file that matches HA SHALL NOT be rewritten only to add them.

#### Scenario: Entity without changes
- **WHEN** pulling an enabled entity that nobody changed
- **THEN** the file has `name: null`, `icon: null`, `area: null`, `labels: []`, `aliases: []`, `hidden: false` and `disabled: false`

#### Scenario: Entity disabled by its integration
- **WHEN** pulling it
- **THEN** the file has `disabled: integration`, and pushing it back writes nothing

#### Scenario: Existing short file
- **GIVEN** a locked file from an earlier version that matches HA and holds only `labels: []`
- **WHEN** running `hactl sync pull`
- **THEN** the file is unchanged and status reports no change

### Requirement: Settings that were not managed before
A locked item whose file and lock come from a hactl version that did not manage one of its settings SHALL be treated as changed in HA when that setting is not at its default. Status SHALL report `remote: "modified"`, pull SHALL add the value, and push SHALL skip it, or refuse it when the file changed too, instead of resetting it. The lock version SHALL stay 1.

#### Scenario: First use after an upgrade
- **GIVEN** a clean workspace from an earlier version, with an entity its integration disabled and an area with a temperature sensor
- **WHEN** running `hactl sync push` and then `hactl sync pull`
- **THEN** push skips those two items, and pull changes only their files

### Requirement: Flag help
Entity and device help for apply and pull SHALL explain the values of `disabled` and `hidden`, that leaving one out enables or shows the item, and that hactl cannot return it to the integration's choice.

#### Scenario: Read a pulled file
- **WHEN** reading `hactl sync pull entity --help`
- **THEN** it explains which value means enabled, disabled by a user and disabled by the integration
