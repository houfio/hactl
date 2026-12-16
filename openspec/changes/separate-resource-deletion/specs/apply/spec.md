# Spec Delta

## REMOVED Requirements

### Requirement: One write command
**Reason**: Removal does not supply a replacement document.
**Migration**: Replace `apply <kind> <id> --delete` with `delete <kind> <id>`.

## ADDED Requirements

### Requirement: Separate resource verbs
`apply <kind> <id>` SHALL require `--file <path|->` for automation, script, scene, helper, dashboard, area, floor, label, entity and device, or `--dir <path>` for component. Energy takes a file and no ID. `delete <kind> <id>` SHALL accept these collection kinds except device, plus integration. Delete takes only `--dry-run` and `--if-hash`. Unsupported kinds, ID counts and input combinations SHALL fail `usage_error` offline.

#### Scenario: No legacy route
- **WHEN** using `apply integration`, any `apply --delete`, or `delete helper input_boolean.guest --file -`
- **THEN** fail before connecting or reading stdin

#### Scenario: Both input and delete
- **WHEN** running `hactl apply automation evening_lights --file auto.yaml --delete`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: Delete a device
- **WHEN** running `hactl delete device 8f3c`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: No reset command
- **WHEN** running `delete energy` or supplying an ID to `apply energy`
- **THEN** reject before connecting

#### Scenario: Guarded deletion
- **WHEN** a target changes after `delete automation evening --dry-run` and the old hash is supplied to `delete automation evening --if-hash <hash>`
- **THEN** fail with `conflict` without removing it; an unguarded delete of an absent item fails with `not_found`

## MODIFIED Requirements

### Requirement: Dry-run preview
`apply` and `delete` with `--dry-run` SHALL NOT write. Each SHALL print `kind` and `id` with these fields:

| Field | Meaning |
| --- | --- |
| `operation` | `create`, `update`, `delete` or `noop` |
| `hash` | Live hash; omitted if absent from HA |
| `diff` | Changed paths with `live` and `local` values; for components, `added`, `changed` and `removed` files |
| `issues` | Unknown references |
| `errors` | Problems HA reports for automations or scripts; omitted for other kinds |

#### Scenario: Preview an update
- **WHEN** running `hactl apply automation evening_lights --file auto.yaml --dry-run`
- **THEN** it prints `operation: "update"`, the live `hash`, the `diff`, `issues` and `errors`, and HA is unchanged

#### Scenario: Preview an invalid automation
- **GIVEN** `auto.yaml` puts `alias` inside a `repeat` block instead of beside it
- **WHEN** running `hactl apply automation evening_lights --file auto.yaml --dry-run`
- **THEN** `errors` holds one entry whose `path` points into that `repeat` block and whose `message` is HA's, and HA is unchanged

### Requirement: Optional hash guard
The live hash SHALL be the SHA-256 of the canonical JSON of the item in its file form (for a component, of its sorted file manifest). With `--if-hash <sha256>`, both verbs SHALL compare it to the live hash immediately before writing and fail with `conflict` on a mismatch or when the item is absent. Without `--if-hash` it SHALL write unconditionally.

#### Scenario: Edited in the UI since the preview
- **GIVEN** `evening_lights` was changed in the HA UI after its hash was read
- **WHEN** running `hactl apply automation evening_lights --file auto.yaml --if-hash <old-hash>`
- **THEN** it fails with `conflict` and HA is unchanged

#### Scenario: No guard
- **WHEN** running `hactl apply automation evening_lights --file auto.yaml`
- **THEN** it writes the automation whatever its live hash

### Requirement: Verified writes
A submitted item equal to the live one SHALL be a `noop` that writes nothing. After a write, hactl SHALL read the item back, or confirm its absence after a delete, and print `{ operation, kind, id, hash, verified: true }`, omitting `hash` after a delete. A read-back that differs from the request after HA's own normalization SHALL fail with `ha_error` naming the differing paths. No local copy of the replaced item is kept.

#### Scenario: Delete leaves no backup
- **WHEN** the user deletes an automation with `hactl delete automation evening_lights`
- **THEN** hactl writes no local copy of the automation

#### Scenario: Unchanged config
- **GIVEN** `evening_lights` is stored exactly as `auto.yaml` describes it
- **WHEN** running `hactl apply automation evening_lights --file auto.yaml`
- **THEN** it prints `operation: "noop"` and writes nothing

#### Scenario: Plural automation keys
- **WHEN** the user applies an automation written with `trigger` and `action`, and HA saves it with `id`, `triggers` and `actions`
- **THEN** the read-back matches and the output has `verified: true`

### Requirement: Editor configs
For `automation`, `script` and `scene`, `<id>` SHALL be the config ID and the file the config as HA stores it. `apply` SHALL create or update and `delete` SHALL remove it through HA's editor API. When no editor config exists but a YAML-defined item of that kind uses `<id>`, apply SHALL fail with `conflict` naming its entity, without writing. Deleting a missing config SHALL fail with `not_found`.

#### Scenario: YAML automation with the same ID
- **GIVEN** automation `hall_motion` is defined in YAML
- **WHEN** running `hactl apply automation hall_motion --file auto.yaml`
- **THEN** it fails with `conflict` naming `automation.hall_motion`, and HA is unchanged

### Requirement: Delete orphaned entities
`hactl delete entity <entity_id>` SHALL delete only an orphaned registry entry: its state is restored, or it has no state and its config entry is absent or not loaded, or it has no config entry and is not disabled. Any other entity SHALL fail with `conflict` without writing, because HA would register it again.

#### Scenario: Entity of a loaded integration
- **WHEN** the user deletes an entity whose integration is loaded and provides it
- **THEN** it fails with `conflict` and nothing changes

### Requirement: Integrations
`hactl delete integration <entry-id>` SHALL remove the config entry by ID. The preview's `diff` SHALL list the entities the entry owns, the devices removed because it is their only entry and the devices only unlinked. The result SHALL add HA's `requireRestart`. The removal cannot be undone and references to its entities stay.

#### Scenario: Preview a removal
- **WHEN** running `hactl delete integration 01ABC --dry-run`
- **THEN** it lists the entities and devices the removal affects, and HA is unchanged

### Requirement: Component restart and removal
A verified component change SHALL report `restartRequired: true`; apply SHALL NOT run the files, check the configuration or restart HA. `delete component <domain>` SHALL remove `custom_components/<domain>` and fail with `conflict`, without removing anything, while HA lists an integration entry for that domain. A failed transfer SHALL fail with `ha_error`; running the same apply again completes it.

#### Scenario: Component still configured
- **GIVEN** HA lists an integration entry for `my_integration`
- **WHEN** running `hactl delete component my_integration`
- **THEN** it fails with `conflict` naming the entry, and nothing is removed
