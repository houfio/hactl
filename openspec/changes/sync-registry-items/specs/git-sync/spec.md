# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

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

### Requirement: Push refuses entities renamed in HA
Before its first write, push SHALL fail with `conflict`, even with `--force`, when a locked entity's registry ID now carries another entity ID, naming both IDs and hinting to run `hactl sync pull`.

#### Scenario: Push after a UI rename
- **GIVEN** locked `light.lamp` was renamed to `light.reading_lamp` in the HA UI and its file was edited locally
- **WHEN** the user runs `hactl sync push --force`
- **THEN** push fails with `conflict` naming `light.lamp` and `light.reading_lamp` and writes nothing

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
