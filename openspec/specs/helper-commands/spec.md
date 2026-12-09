# helper-commands Specification

## Purpose

Lets a person or agent read UI-created Home Assistant helpers and create, replace, delete and restore them with previews, hash guards, backups and read-back verification.

## Requirements

### Requirement: Read helpers
`hactl get helpers` SHALL list helpers of `input_boolean`, `input_button`, `input_datetime`, `input_number`, `input_select`, `input_text`, `counter`, `timer` and `schedule` as `{ id, entity, name, hash }` sorted by `id` (`<domain>.<id>`), without SSH. YAML-defined helpers SHALL appear without `hash`. `hactl get helpers <domain>.<id>` SHALL print `{ id, entity, hash, config }` for a UI-created helper and fail with `not_found` otherwise.

#### Scenario: YAML-defined helper in the list
- **GIVEN** `input_boolean.guest_mode` is defined in YAML
- **WHEN** the user runs `hactl get helpers`
- **THEN** its entry has `id` and `entity` but no `hash`

#### Scenario: Inspect one helper
- **WHEN** the user runs `hactl get helpers input_number.target_temp`
- **THEN** it prints the stored settings without `id` as `config`, the hash and the entity ID

### Requirement: Orphaned helper entities
A registry entry of a helper domain whose entity HA only restored (state `restored: true`) and that has no storage item SHALL NOT count as a helper: `get helpers` SHALL leave it out, and `apply helper <domain>.<id> --if-absent` SHALL create the helper, which HA attaches to that registry entry, keeping its entity ID and registry settings.

#### Scenario: YAML definition removed
- **GIVEN** `input_number.cycle_days` was removed from YAML and HA keeps its entity as restored and `unavailable`
- **WHEN** the user runs `hactl apply helper input_number.cycle_days --file days.json --if-absent`
- **THEN** the helper is created with entity `input_number.cycle_days` and its registry settings, and the output reports `operation: "create"`

### Requirement: Helper input
`hactl apply helper <domain>.<id>` SHALL require exactly one of `--file <path|->` (one JSON object of the domain's stored settings, without `id`) or `--delete`. An unsupported domain, an ID not matching `^[a-z0-9]+(_[a-z0-9]+)*$`, non-object input or a redaction placeholder SHALL fail with `usage_error` before connecting.

#### Scenario: Unsupported domain
- **WHEN** the user runs `hactl apply helper template.outside --file t.json --if-absent`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Helper hash and guards
The helper hash SHALL be the SHA-256 of the canonical JSON of its stored settings without `id`. Outside `--dry-run`, a write SHALL require exactly one of `--if-hash <sha256>` for an existing UI-created helper or `--if-absent` for a missing one, rechecked immediately before writing. YAML-defined helpers SHALL be refused with `conflict`.

#### Scenario: Stale hash
- **WHEN** the helper changed in HA after the user read its hash
- **THEN** apply fails with `conflict` and writes nothing

#### Scenario: YAML-defined helper
- **WHEN** the user applies a file to a YAML-defined helper with `--if-absent`
- **THEN** it fails with `conflict` and creates nothing

### Requirement: Create helpers with the requested ID
A create SHALL produce a helper whose ID is exactly the requested ID and whose entity ID is `<domain>.<id>` when that entity ID is free. When HA assigns another ID, the command SHALL fail with `ha_error` naming the created ID and the `--delete` command that removes it. When the follow-up update fails, it SHALL fail with `ha_error` naming the live hash and the `--if-hash` command that finishes the write.

#### Scenario: Rename fails after create
- **WHEN** HA creates `input_select.scene_mode` but refuses the update to the real body
- **THEN** the command fails with `ha_error`, the helper stays named `scene_mode`, and the hint holds its hash

#### Scenario: Create a toggle
- **WHEN** the user runs `hactl apply helper input_boolean.night_mode --file night.json --if-absent` with name `Night mode`
- **THEN** HA lists item `night_mode` named `Night mode` with entity `input_boolean.night_mode`, and the output reports `operation: "create"` and the verified hash

### Requirement: Helper preview, backup and read-back
`--dry-run` SHALL print the redacted operation, live hash or `absent: true`, desired hash and diff without writing. Before replacing or deleting a helper, apply SHALL write a private backup of its settings, ID, context and normalized URL. After writing, it SHALL read the helper back and report verified persistence only when it matches the desired settings after HA's defaults and formats are applied.

#### Scenario: HA fills a default
- **WHEN** the desired `input_number` body omits `mode` and HA stores the default `slider`
- **THEN** the read-back counts as a match and the output hash covers the stored form

### Requirement: Delete helpers
`hactl apply helper <domain>.<id> --delete --if-hash <sha256>` SHALL back up and delete the helper, verify it is no longer listed and print `{ operation: "delete", id, backupId, verified: true }`. The preview SHALL name the entity HA removes with it. Deleting a missing helper SHALL fail with `not_found`.

#### Scenario: Entity removed with the helper
- **WHEN** the user previews deleting `counter.visits`
- **THEN** the preview names `counter.visits` as the entity HA removes, including its registry settings

### Requirement: Helper rollback
`hactl rollback <backup-id>` SHALL accept helper backups bound to their context name, normalized URL and ID. `--if-hash` SHALL restore the backed-up settings and `--if-absent` SHALL recreate a deleted helper with its ID, both verified by read-back. Rollback SHALL NOT restore entity registry settings.

#### Scenario: Recreate a deleted helper
- **GIVEN** `timer.laundry` was deleted and its backup ID printed
- **WHEN** the user runs `hactl rollback <backup-id> --if-absent`
- **THEN** HA lists `laundry` again with its previous settings and entity `timer.laundry`
