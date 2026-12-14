# git-sync Specification

## Purpose

Lets agents and people keep Home Assistant configuration in a Git workspace: `hactl sync pull` and `hactl sync push` run `get` and `apply` over its files, with a committed lock file recording which items it manages.

## Requirements

### Requirement: Workspace layout
The current directory SHALL be the workspace; sync does not search parents. Items SHALL be `<id>.yaml` files in `floors`, `labels`, `areas`, `automations`, `scripts`, `scenes`, `helpers` (`<domain>.<id>`), `devices`, `entities` and `dashboards` (`<url-path>`), or `custom_components/<domain>/` trees, each holding what `hactl apply` accepts for the kind. Other files in those folders, symlinks and invalid IDs SHALL fail with `config_error` before contacting HA.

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
`hactl-lock.json` SHALL hold `version: 1` and `items`, mapping each kind, named as `hactl apply` names it, to its managed IDs with an entry `{ hash }`, plus `id` for entities: `hash` is the SHA-256 of the item's canonical file form (for a component, its sorted file manifest) as last pulled or verified by push, `id` the entity's internal registry ID. Any other shape, version or entry field SHALL fail with `config_error`. hactl SHALL rewrite the lock after pulls and verified push operations.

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
- **WHEN** the user runs `hactl sync pull entity light.kitchen`
- **THEN** `entities/light.kitchen.yaml` holds its metadata as `hactl apply entity` accepts it, the lock lists it under `entity` with its hash and internal registry ID, and no other entity is pulled

### Requirement: Workspace without a lock
A directory without `hactl-lock.json` SHALL NOT count as a workspace: `hactl sync pull` without arguments, and `hactl sync push` when no kind folder holds an item either, SHALL fail with `config_error` and a hint to start one with `hactl sync pull <kind> <id>`, without contacting HA or writing anything. A targeted pull or a push with item files SHALL start the workspace and create the lock.

#### Scenario: Bare pull outside a workspace
- **GIVEN** the current directory has no `hactl-lock.json`
- **WHEN** the user runs `hactl sync pull`
- **THEN** it fails with `config_error` and a hint to start a workspace with `hactl sync pull <kind> <id>`, without contacting HA, and no lock is created

#### Scenario: Push outside a workspace
- **GIVEN** the current directory has no `hactl-lock.json` and no item files
- **WHEN** the user runs `hactl sync push`
- **THEN** it fails with `config_error` and the same hint, without contacting HA

### Requirement: Registry files describe the whole record
In sync, an area, floor, label, device or entity file SHALL describe the whole record: a field it omits SHALL be cleared, text and numbers to empty, lists to `[]`, and `hidden` and `disabled` to false. An entity file holding `entityId` SHALL fail with `config_error` before contacting HA, hinting to rename the entity in HA or with `hactl apply entity` and then pull.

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
- **WHEN** the user runs `hactl sync pull automation evening_lights`
- **THEN** `automations/evening_lights.yaml` holds its config and the lock lists `evening_lights` with its hash

#### Scenario: Targeted pull over local edits
- **GIVEN** a locked script's file was edited locally and the script was also changed in the HA UI
- **WHEN** the user runs `hactl sync pull script <id>`
- **THEN** it fails with `conflict` naming the file, and the file and lock are unchanged

#### Scenario: Forced pull
- **GIVEN** the same script and file
- **WHEN** the user runs `hactl sync pull script <id> --force`
- **THEN** the file holds HA's version and the lock records its hash

### Requirement: Pull everything managed
`hactl sync pull` without arguments SHALL refresh every locked ID from HA and print `{ pulled, removed, renamed, skipped }`, each a list of `{ kind, id }`, with `renamed` entries also holding `from`. A locked ID HA no longer has SHALL have its file removed and its lock entry dropped. A file with local edits, including one whose item HA no longer has, SHALL be left unchanged with its lock entry and listed in `skipped` unless `--force` is given. Files not in the lock SHALL be left untouched.

#### Scenario: Edited in the UI
- **GIVEN** a locked script was changed in the HA UI and its file has no local edits
- **WHEN** the user runs `hactl sync pull`
- **THEN** its file holds HA's version and `git diff` shows the change

#### Scenario: Deleted in the UI
- **GIVEN** a locked helper was deleted in HA and its file has no local edits
- **WHEN** the user runs `hactl sync pull`
- **THEN** its file and lock entry are removed

#### Scenario: Unpushed local edit
- **GIVEN** a locked helper's file was edited locally and not pushed
- **WHEN** the user runs `hactl sync pull`
- **THEN** the file and its lock entry are unchanged and the helper is listed in `skipped`

### Requirement: Locked entities are found by their registry ID
Sync SHALL look up a locked entity by the internal registry ID in its lock entry's `id` first, and by its entity ID when no registry entry has that ID, recording the entity's current registry ID after every pull and verified push operation.

#### Scenario: Workspace pushed to another instance
- **GIVEN** `light.kitchen` is locked with a registry ID another instance does not have, and that instance has `light.kitchen`
- **WHEN** the user pushes to that instance
- **THEN** push updates `light.kitchen` and the lock records that instance's registry ID

#### Scenario: Entity re-registered under the same entity ID
- **GIVEN** `light.kitchen` is locked, and its integration was removed and added again so the entity has a new registry ID
- **WHEN** the user runs `hactl sync pull`
- **THEN** its file is refreshed from `light.kitchen` and the lock records the new registry ID

### Requirement: Pull follows entity renames made in HA
When a locked entity's registry ID now carries another entity ID, pull SHALL move its file and lock entry to the new ID and refresh it, and a bare pull SHALL list it in `renamed` with `from`. A file with local edits, or a new ID that already has a file or lock entry, SHALL leave everything unchanged: a bare pull lists it in `skipped`, a targeted pull of the old ID fails with `conflict`.

#### Scenario: Renamed in the UI
- **GIVEN** locked `entities/light.lamp.yaml` has no local edits, and the entity was renamed to `light.reading_lamp` in the HA UI
- **WHEN** the user runs `hactl sync pull`
- **THEN** the file is `entities/light.reading_lamp.yaml`, the lock lists `light.reading_lamp` instead of `light.lamp`, and the result lists it in `renamed` with `from: light.lamp`

#### Scenario: Targeted pull of the old ID
- **GIVEN** the rename from "Renamed in the UI"
- **WHEN** the user runs `hactl sync pull entity light.lamp`
- **THEN** the file and lock entry move to `light.reading_lamp` and the result's `id` is `light.reading_lamp`

#### Scenario: Renamed in the UI with local edits
- **GIVEN** locked `entities/light.lamp.yaml` was edited locally, and the entity was renamed in the HA UI
- **WHEN** the user runs `hactl sync pull`
- **THEN** the file and lock entry are unchanged and `light.lamp` is listed in `skipped`

### Requirement: Pull leaves matching files untouched
When a workspace file already matches the live item, pull SHALL NOT rewrite it, so its bytes, comments and formatting stay as they are, and SHALL record the live hash in the lock. The only exception is the first line of a file whose kind defines a header, as "Header refresh on matching files" describes.

#### Scenario: Comment survives a pull
- **GIVEN** `automations/evening_lights.yaml` matches HA and holds a comment
- **WHEN** the user runs `hactl sync pull`
- **THEN** the file is byte-for-byte unchanged

#### Scenario: hactl line in a kind without a header
- **GIVEN** `automations/evening_lights.yaml` matches HA and starts with `# hactl: notes`
- **WHEN** the user runs `hactl sync pull`
- **THEN** the file is byte-for-byte unchanged

### Requirement: Generated header line
For kinds that define a header, every file `sync pull` writes SHALL start with one line `# hactl: <text>` describing the live item, unless the kind has no text for that item. The text SHALL be a single line: control characters become spaces, runs of whitespace collapse to one and the ends are trimmed. Kinds without a header SHALL get no such line. The header SHALL NOT affect the file form, the lock hash or push.

#### Scenario: Pulled device file starts with its header
- **GIVEN** HA has a device with manufacturer `Acme`, model `X1 Lamp`, name `Desk lamp` and identifiers from `zha`
- **WHEN** the user runs `hactl sync pull device <id>`
- **THEN** the first line of `devices/<id>.yaml` is `# hactl: Acme X1 Lamp, Desk lamp (zha)` and the lock hash equals the hash of the file form without it

#### Scenario: Kind without a header
- **WHEN** the user runs `hactl sync pull automation evening_lights`
- **THEN** `automations/evening_lights.yaml` has no `# hactl:` line

#### Scenario: Header text with a line break
- **GIVEN** a device whose name holds a newline
- **WHEN** the user pulls it
- **THEN** the header is one line with the newline replaced by a space

#### Scenario: Push ignores the header
- **GIVEN** a locked device file whose `# hactl:` line was edited by hand and whose fields match HA
- **WHEN** the user runs `hactl sync push`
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
- **WHEN** the user runs `hactl sync pull`
- **THEN** only the first line changes, to `# hactl: Acme X1 Lamp, Desk lamp (zha)`, and the user comments and formatting are unchanged

#### Scenario: Header inserted above a user comment
- **GIVEN** a locked device file matches HA and starts with the user comment `# under the desk`
- **WHEN** the user runs `hactl sync pull`
- **THEN** the device header is inserted as the first line and `# under the desk` follows it unchanged

#### Scenario: Current header left alone
- **GIVEN** a locked device file matches HA and starts with its current header
- **WHEN** the user runs `hactl sync pull`
- **THEN** the file is byte-for-byte unchanged

#### Scenario: Edited file keeps its header
- **GIVEN** a locked device file with local edits and a stale header
- **WHEN** the user runs `hactl sync pull`
- **THEN** the file is unchanged and listed in `skipped`

### Requirement: Local edits
A workspace file SHALL count as having local edits when it exists, does not match the live item, and either its ID is not locked or its content no longer matches its lock hash. Content SHALL be compared in file form, so formatting and comments never count as edits.

#### Scenario: Reformatted file
- **GIVEN** a locked file was only re-indented and given comments
- **WHEN** the user runs `hactl sync pull` after the item changed in HA
- **THEN** the file is replaced with HA's version and not skipped

### Requirement: Pulled YAML is unambiguous
Every YAML file `sync pull` writes SHALL quote each string scalar, value or key, that a YAML 1.1 or YAML 1.2 parser would resolve to anything other than that string, such as a number, boolean, null or date. Parsing the file with either version SHALL give the live item's file form.

#### Scenario: Sexagesimal-looking string
- **GIVEN** a live automation has `offset: "0:00:00"`
- **WHEN** the user runs `hactl sync pull automation <id>`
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
`hactl sync push` SHALL plan one `hactl apply` per item: a file whose ID is locked is an update or no-op, a file whose ID is not locked is a create (an update when HA already has that ID, which push then takes over), and a locked ID without a file is a delete. IDs neither locked nor present as files SHALL never be read or changed.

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
`hactl sync push --dry-run` SHALL print a JSON array of `{ kind, id, operation, diff, issues, errors }`, as `hactl apply --dry-run` reports them, for every planned operation that is not a no-op, adding `conflict: true` to each operation push would refuse, and SHALL NOT change HA, the workspace or the lock.

#### Scenario: Review before pushing
- **WHEN** the user runs `hactl sync push --dry-run` after editing one automation
- **THEN** it prints one `update` with its diff and changes nothing

#### Scenario: Preview a conflict
- **GIVEN** a locked automation was edited locally and in the HA UI
- **WHEN** the user runs `hactl sync push --dry-run`
- **THEN** its `update` has `conflict: true` and nothing changes

#### Scenario: Preview an invalid automation
- **GIVEN** a changed automation file puts `alias` inside a `repeat` block
- **WHEN** the user runs `hactl sync push --dry-run`
- **THEN** its operation lists the problem in `errors` as `hactl apply --dry-run` does, and nothing changes

### Requirement: Push checks before writing
Before its first write, push SHALL parse every file and run every check `apply` runs before writing (config validation, references, YAML-defined collisions, dashboard paths, component removal blocked by an integration entry). References to the entity IDs of helpers and scripts the same push creates SHALL count as known. Any failure SHALL stop push before writing anything. `--allow-unknown-refs` SHALL be passed to every operation.

#### Scenario: Automation uses a new helper
- **GIVEN** the workspace adds `helpers/input_boolean.guest_mode.yaml` and an automation referencing `input_boolean.guest_mode`
- **WHEN** the user pushes
- **THEN** the reference check passes, the helper is created before the automation, and both are verified

#### Scenario: Unknown reference
- **WHEN** one of three changed automations references `light.nonexistent`
- **THEN** push fails with `not_found` naming it and writes nothing

#### Scenario: Invalid automation
- **GIVEN** the workspace changes two helpers and an automation that HA's validator rejects
- **WHEN** the user pushes
- **THEN** push fails with `config_invalid` naming the automation's first problem, writes nothing and leaves the lock unchanged

### Requirement: Push references to items it creates or deletes
Push's reference check SHALL count the areas, floors and labels the same push creates, and the entity IDs of the helpers and scripts it creates, as known, and the same items of the ones it deletes as unknown.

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
Before its first write, push SHALL treat a locked item as a conflict when its operation is not a no-op and HA's item no longer matches its lock hash, including an item HA no longer has that the workspace still holds. Any conflict SHALL fail push with `conflict` naming every conflicting item, writing nothing, unless `--force` is given. A no-op whose live hash differs from the lock SHALL only update the lock.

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
- **WHEN** the user runs `hactl sync push --force`
- **THEN** HA holds the workspace version and the lock records its hash

#### Scenario: Same edit on both sides
- **GIVEN** a locked script was changed identically in the HA UI and in its file
- **WHEN** the user pushes
- **THEN** nothing is written to HA and the lock records the new hash

#### Scenario: Taking over an unlocked item
- **GIVEN** HA has automation `kitchen_motion`, which is not locked
- **WHEN** the workspace gains `automations/kitchen_motion.yaml` and the user pushes
- **THEN** push updates it without a conflict and locks it with its hash

### Requirement: Push refuses entities renamed in HA
Before its first write, push SHALL fail with `conflict`, even with `--force`, when a locked entity's registry ID now carries another entity ID, naming both IDs and hinting to run `hactl sync pull`.

#### Scenario: Push after a UI rename
- **GIVEN** locked `light.lamp` was renamed to `light.reading_lamp` in the HA UI and its file was edited locally
- **WHEN** the user runs `hactl sync push --force`
- **THEN** push fails with `conflict` naming `light.lamp` and `light.reading_lamp` and writes nothing

### Requirement: Push order and progress
Push SHALL create and update floors, then labels, areas, helpers, scripts, scenes, automations, devices, entities, dashboards and components, then delete in the reverse order. Each operation SHALL be a verified `apply`, and the lock SHALL be rewritten after each verified operation. Push SHALL stop at the first failure, naming the failed item and the number of completed operations; later operations are not attempted.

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
An entity or device file whose item HA does not have SHALL fail push before writing with `not_found`, or with `conflict` when its ID is locked. An unlocked entity file is the exception when the same push creates a helper, script, scene or automation: it SHALL be checked again right before its write and fail then if the entity is still absent. `push --dry-run` SHALL mark it `pending: true`.

#### Scenario: Metadata for a helper the push creates
- **GIVEN** the workspace adds `helpers/input_boolean.guest_mode.yaml` and `entities/input_boolean.guest_mode.yaml` with aliases
- **WHEN** the user pushes
- **THEN** the helper is created, then the entity's aliases are set, and both are locked

#### Scenario: Preview of a pending entity
- **GIVEN** the workspace from "Metadata for a helper the push creates"
- **WHEN** the user runs `hactl sync push --dry-run`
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
- **THEN** push fails with `conflict` naming it and writes nothing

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
On success push SHALL print `{ operations, restartRequired }`: `operations` lists `{ kind, id, operation }` for every write in order, omitting no-ops, and `restartRequired` is `true` when a component changed. Push SHALL NOT reload, check the configuration or restart HA.

#### Scenario: Component updated
- **WHEN** a push updates a custom component
- **THEN** the result has `restartRequired: true` and HA is not restarted

### Requirement: Sync help
`hactl sync --help` SHALL explain the lock hashes, when push and pull report `conflict` or skip a file, how to resolve it with `sync pull`, `git diff` or `--force`, recommend `sync push --dry-run` before pushing, and recommend a committed `.hactl.json` in the workspace to select the target context.

#### Scenario: Help explains conflicts
- **WHEN** the user runs `hactl sync --help`
- **THEN** it describes the lock hashes, `conflict`, `--force` and the committed `.hactl.json`
