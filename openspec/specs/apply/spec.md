# apply Specification

## Purpose

Create, replace or delete managed configuration with previews, guards and read-back verification. Initialize YAML packages explicitly and manage source files without claiming their runtime entities.

## Requirements

### Requirement: Separate resource verbs
`apply <kind> <id>` SHALL require `--file <path|->` for automation, script, scene, helper, dashboard, area, floor, label, entity and device, or `--dir <path>` for component. Energy takes a file and no ID. `delete <kind> <id>` SHALL accept these collection kinds except device, plus integration. Delete takes only `--dry-run`, `--if-hash` and preview-only `--references`. Unsupported kinds, ID counts and input combinations SHALL fail `usage_error` offline.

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

### Requirement: File input
Except for package source, `--file` SHALL hold one YAML 1.2 or JSON mapping of JSON-compatible values; `-` reads standard input. Duplicate keys, custom tags such as `!include` or `!secret`, non-JSON values, a non-mapping document and input over the documented size and nesting bounds SHALL fail with `usage_error` before connecting.

#### Scenario: YAML automation
- **WHEN** running `hactl apply automation evening_lights --file auto.yaml` with a YAML mapping
- **THEN** the automation is written from that mapping

#### Scenario: Secret tag
- **WHEN** the file holds `password: !secret mqtt`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Dry-run preview
With `--dry-run`, `apply` and `delete` SHALL print `kind`, `id` and these fields without writing:

| Field | Meaning |
| --- | --- |
| `operation` | `create`, `update`, `delete` or `noop` |
| `hash` | Live hash; omitted if absent from HA |
| `diff` | Changed paths with `live` and `local` values; for components, `added`, `changed` and `removed` files |
| `issues` | Unknown references as `{path, target: {kind, id}}` |
| `errors` | HA validation problems; automations and scripts only |

#### Scenario: Preview an update
- **WHEN** running `hactl apply automation evening_lights --file auto.yaml --dry-run`
- **THEN** it prints `operation: "update"`, the live `hash`, the `diff`, `issues` and `errors`, and HA is unchanged

#### Scenario: Preview an invalid automation
- **GIVEN** `auto.yaml` puts `alias` inside a `repeat` block instead of beside it
- **WHEN** running `hactl apply automation evening_lights --file auto.yaml --dry-run`
- **THEN** `errors` holds one entry whose `path` points into that `repeat` block and whose `message` is HA's, and HA is unchanged

### Requirement: Config validation
Apply SHALL have Home Assistant validate the triggers, conditions and actions (a script's sequence) of an automation or script it plans to write, without writing. Its dry run SHALL list the problems as `errors`, each `{ path, message }`: `path` in the file's own keys and path syntax, `message` HA's text. A non-dry apply with problems SHALL fail with `config_invalid` naming the first problem and their count, and SHALL NOT write; no flag overrides it.

#### Scenario: Invalid action
- **GIVEN** `auto.yaml` puts `alias` inside a `repeat` block
- **WHEN** running `hactl apply automation evening_lights --file auto.yaml`
- **THEN** it fails with `config_invalid` naming the path and HA's message, and HA is unchanged

#### Scenario: Valid script
- **WHEN** the user applies a script whose sequence HA accepts
- **THEN** the dry run shows `errors: []` and the write proceeds as before

#### Scenario: Singular automation keys
- **WHEN** the user applies an automation written with `trigger`, `condition` and `action`
- **THEN** those blocks are validated, and error paths start with the singular key as written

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

### Requirement: Reference checks
Before writing an automation, script, scene, dashboard, area, entity, device or Energy preferences, apply SHALL check [literal references](../discovery/spec.md#requirement-literal-reference-evidence) against the live instance. An unknown reference SHALL fail with `not_found` naming it, without writing, unless `--allow-unknown-refs` is given. This override does not bypass a failed inventory read.

#### Scenario: Energy targets
- **WHEN** preparing Energy preferences
- **THEN** check explicit statistics against Recorder metadata and price and capacity entity IDs against HA

#### Scenario: Hallucinated entity ID
- **GIVEN** `light.nonexistent` does not exist
- **WHEN** the user applies an automation referencing `light.nonexistent`
- **THEN** it fails with `not_found` naming `light.nonexistent`, and HA is unchanged

#### Scenario: Template skipped
- **WHEN** an automation action uses `entity_id: "{{ trigger.entity_id }}"`
- **THEN** the template is not treated as an unknown entity ID

### Requirement: Editor configs
For `automation`, `script` and `scene`, `<id>` SHALL be the config ID and the file the config as HA stores it. `apply` SHALL create or update and `delete` SHALL remove it through HA's editor API. When no editor config exists but a YAML-defined item of that kind uses `<id>`, apply SHALL fail with `conflict` naming its entity, without writing. Deleting a missing config SHALL fail with `not_found`.

#### Scenario: YAML automation with the same ID
- **GIVEN** automation `hall_motion` is defined in YAML
- **WHEN** running `hactl apply automation hall_motion --file auto.yaml`
- **THEN** it fails with `conflict` naming `automation.hall_motion`, and HA is unchanged

### Requirement: Helpers
For `helper`, `<id>` SHALL be `<domain>.<id>` for a storage helper of `input_boolean`, `input_button`, `input_datetime`, `input_number`, `input_select`, `input_text`, `counter`, `timer` or `schedule`, and the file its stored settings without `id`. A YAML-defined helper SHALL fail with `conflict`. When a create yields another ID than requested, apply SHALL fail with `ha_error` naming the created ID.

#### Scenario: Create a helper
- **WHEN** running `hactl apply helper input_boolean.guest_mode --file guest.yaml` and no such helper exists
- **THEN** it creates `input_boolean.guest_mode` and verifies it

#### Scenario: Unsupported domain
- **WHEN** running `hactl apply helper sensor.x --file x.yaml`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Dashboards
For `dashboard`, `<id>` SHALL be the exact URL path of a named storage dashboard, and the file `{ title, icon, sidebar, requireAdmin, config }` with `config` the body, omitted for a dashboard without a saved body. A create SHALL require `title` and a URL path with a hyphen. A YAML-mode dashboard or a path HA serves as another panel SHALL fail with `conflict`. In recovery mode, writes SHALL fail with `ha_error`.

#### Scenario: Create a dashboard
- **WHEN** the user applies `dashboard wall-tablet` with a file holding `title` and `config`, and the path is not listed
- **THEN** it creates the dashboard with that metadata and body and verifies both

#### Scenario: Default dashboard
- **WHEN** the user applies `dashboard lovelace`
- **THEN** it updates the default dashboard if HA lists it, and otherwise fails with `usage_error`, explaining that HA only creates it after an edit in the UI and a restart

#### Scenario: Built-in panel path
- **WHEN** the user applies `dashboard energy-x` and HA already serves that path as a panel
- **THEN** it fails with `conflict` without writing

### Requirement: Areas, floors and labels
For `area`, `floor` and `label`, the file SHALL hold the writable fields of `get` excluding `id`. Require a nonempty `name` on create and update. Omitted or null optional text and numeric fields clear; lists become `[]`. When `<id>` does not exist, create the item and report the ID HA derives from its name. Delete clears the item from records that use it.

#### Scenario: Rename an area
- **GIVEN** an area with a custom icon and aliases
- **WHEN** applying `area kitchen` with only `name: Kitchen and dining`
- **THEN** the name changes, the icon clears and aliases become empty

#### Scenario: Create a floor
- **WHEN** the user applies `floor attic` with `name: Attic` and no floor `attic` exists
- **THEN** it creates the floor and prints the ID HA assigned

#### Scenario: Incomplete update
- **WHEN** updating a label with only a color
- **THEN** fail `usage_error` naming `name` without writing

### Requirement: Entity and device metadata
`entity` and `device` SHALL replace only writable metadata: `name`, `area`, `labels`, `disabled`, plus `icon`, `aliases`, `hidden` for entities. Omitted or null fields clear user overrides and set lists to `[]`. Neither kind can be created. Standalone `entityId` explicitly renames an entity; omission keeps its ID. Preview SHALL warn that references are not updated.

#### Scenario: Move a light to another area
- **WHEN** applying `entity light.kitchen` with only `area: dining`
- **THEN** assign the new area, clear other writable overrides and retain the entity ID

#### Scenario: Unknown entity
- **WHEN** the user applies `entity light.nope`
- **THEN** it fails with `not_found`

#### Scenario: Clear device overrides
- **WHEN** applying `{}` to an existing device
- **THEN** clear the user's name, area, labels and disable override without modifying integration-provided details

#### Scenario: Integration-owned restriction
- **WHEN** exporting an entity that its integration disabled, changing only its name and applying the result
- **THEN** set the name, leave the entity disabled and send no reset for it

### Requirement: Delete orphaned entities
`hactl delete entity <entity_id>` SHALL delete only an orphaned registry entry: its state is restored, or it has no state and its config entry is absent or not loaded, or it has no config entry and is not disabled. Any other entity SHALL fail with `conflict` without writing, because HA would register it again.

#### Scenario: Entity of a loaded integration
- **WHEN** the user deletes an entity whose integration is loaded and provides it
- **THEN** it fails with `conflict` and nothing changes

### Requirement: Integrations
`hactl delete integration <entry-id>` SHALL remove the config entry by ID. The preview's `diff` SHALL list the entities the entry owns, the devices removed because it is their only entry and the devices only unlinked. The result SHALL add HA's `require_restart` boolean as `restartRequired`. The removal cannot be undone and references to its entities stay.

#### Scenario: Preview a removal
- **WHEN** running `hactl delete integration 01ABC --dry-run`
- **THEN** it lists the entities and devices the removal affects, and HA is unchanged

### Requirement: Custom components
`hactl apply component <domain> --dir <path>` SHALL use the active context's SSH route and make `custom_components/<domain>` on the instance exactly match the local tree, removing live files the tree omits, ignoring `__pycache__` folders and `.pyc` files. Symlinks, special files and paths escaping the tree SHALL be refused on either side. A context without `ssh` SHALL fail with `ssh_not_configured`.

#### Scenario: Module dropped locally
- **GIVEN** the live component has `legacy.py` and the local tree does not
- **WHEN** the user applies the component
- **THEN** `legacy.py` is removed on the instance and the final manifest is verified

### Requirement: Component restart and removal
A verified component change SHALL report `restartRequired: true`; apply SHALL NOT run the files, check the configuration or restart HA. `delete component <domain>` SHALL remove `custom_components/<domain>` and fail with `conflict`, without removing anything, while HA lists an integration entry for that domain. A failed transfer SHALL fail with `ha_error`; running the same apply again completes it.

#### Scenario: Component still configured
- **GIVEN** HA lists an integration entry for `my_integration`
- **WHEN** running `hactl delete component my_integration`
- **THEN** it fails with `conflict` naming the entry, and nothing is removed

### Requirement: Complete managed documents
`apply` and `sync push` SHALL interpret the same valid document as the same complete managed state. Omitted optional fields clear or take documented defaults, never inherit live values. Reject missing required fields, unsupported managed keys and unrepresentable changes before writing. Preserve HA-owned bookkeeping and identity unless an explicit supported operation changes identity. Preview all resulting removals and resets.

#### Scenario: Different starting states
- **WHEN** the same document is applied to two compatible records with different optional metadata
- **THEN** their managed forms converge, unrelated HA-owned data remains intact and repeating the write is a no-op

#### Scenario: Transport accepts only patches
- **WHEN** HA would retain an omitted field if not explicitly cleared
- **THEN** send its reset value or reject the change; never report success while the old managed value remains

### Requirement: Energy document replacement
`apply energy --file <path|->` SHALL replace all four managed lists in document order, treating each omitted list as `[]`. Reject unknown input sections and malformed documents. Never submit unmanaged sections. Initialize absent preferences on first write. Use `preferences` in results, honor `--if-hash`, preview removals and verify the canonical managed result by fresh read.

#### Scenario: Replace a device list
- **GIVEN** two electricity consumers and a grid source
- **WHEN** previewing a file listing only the second consumer
- **THEN** show the removed consumer and the omitted grid source without writing; execution leaves only the second consumer

#### Scenario: Explicit clear
- **WHEN** applying `{}` to existing preferences
- **THEN** clear every managed list while preserving unmanaged sections; reject an empty or whitespace-only file before connecting

#### Scenario: Statistics are not entity IDs
- **WHEN** an accepted statistic has no matching entity in the state registry
- **THEN** do not reject it solely for that reason; report HA validation failures without silently dropping entries

#### Scenario: HA normalization
- **WHEN** HA derives `stat_rate` from `power_config` after a write
- **THEN** verification tolerates the derived value, not a changed source, lost device or reordered list

### Requirement: Discovery does not grant ownership
For a known read-only helper, `get --config`, `apply helper`, `delete helper` and `sync pull helper` SHALL fail with `conflict` and point to its actual management route when known. Only storage helper IDs qualify for workspace files. Invalid workspace IDs SHALL fail `config_error` before writes. The capability table SHALL qualify helper writes as storage only.

#### Scenario: No partial export
- **WHEN** requesting `get helper <id> --config` for an options-backed helper
- **THEN** fail with empty stdout without opening an options flow or acquiring a lock

#### Scenario: No indirect creation
- **WHEN** a workspace includes a config-entry helper file alongside a valid edit
- **THEN** reject the batch without writing either item

### Requirement: Source file input and preview
Package files SHALL be bounded UTF-8 YAML with one mapping, no duplicate keys and no local resolution of HA tags. Permit `!secret` and HA include references as source. Reject malformed input with `usage_error` before connecting. For package previews and guards, replace canonical JSON hashes with SHA-256 of raw bytes and path-value diffs with size and hash metadata for present sides. Never claim HA validated a candidate.

#### Scenario: Source-only edit
- **WHEN** a comment changes above a `!secret` reference
- **THEN** preview an update without resolving the secret, displaying source contents or staging any files

### Requirement: Explicit package initialization
`init packages` SHALL use SSH to create the missing directory and add the missing direct include without reformatting configuration.yaml. Back up the original before replacement, refuse drift and unsafe or ambiguous layouts, and verify changes. Report actions and any backup path without configuration contents. Never activate automatically.

#### Scenario: Preview and repeat
- **WHEN** previewing with `--dry-run` or repeating initialization on a configured installation
- **THEN** make no changes and create no backup

### Requirement: Guarded package writes
`apply package <id> --file <path|->` SHALL replace one whole file; `delete package <id>` SHALL remove only that file. Use byte hashes for guards. Refuse concurrent changes detected before replacement, preserve other files and verify bytes or absence before reporting success. Changed files SHALL report `restartRequired: true` conservatively. Never auto-check, reload or restart.

#### Scenario: File changed remotely
- **WHEN** a guarded replacement encounters a different remote hash
- **THEN** fail with `conflict` without overwriting the remote edit

#### Scenario: Configuration still pending
- **WHEN** verification succeeds
- **THEN** help distinguishes file verification from HA validation and runtime activation, showing `check --strict` and a separate `restart`

### Requirement: Contextual apply help
`apply <kind>` and `delete <kind>` with `--help` SHALL document only that kind's supported operations, identity, input, prerequisites, effects, preview, results and failures without requiring an ID. Both groups SHALL show supported kinds and distinguish complete replacement, removal and local `sync forget`. Unknown or non-writable kinds SHALL fail `usage_error` (252) before connecting.

#### Scenario: Edit metadata
- **WHEN** a user requests `hactl apply entity --help`
- **THEN** show editable fields, omission and null resets, the orphan-only delete rule and how to export a complete file, edit it and preview before writing, without instructions for unrelated kinds

#### Scenario: Mirror a directory
- **WHEN** a user requests `hactl apply component --help`
- **THEN** the page shows `--dir` rather than file input, SSH requirements, removal of omitted files and the restart consequence

#### Scenario: Delete-only kind
- **WHEN** a user requests `hactl delete integration --help`
- **THEN** the example uses `delete integration <entry-id> --dry-run` and the page explains impact and the `restartRequired` result without suggesting a file update

#### Scenario: Unsupported kind
- **WHEN** a user requests `hactl apply service --help`
- **THEN** stderr names the unsupported kind and directs the user to `hactl apply --help`, and stdout is empty

### Requirement: Actionable recovery
An `apply` or `delete` hash conflict SHALL explain how to repeat the preview with the original input mode and without a stale guard. A hint SHALL NOT present an incomplete invocation as a runnable command or repeat stdin contents.

#### Scenario: File input
- **WHEN** an update using `--file` fails its hash guard
- **THEN** the hint says to repeat with the same file and `--dry-run` without `--if-hash`, or gives an equivalent valid preview

#### Scenario: Other input modes
- **WHEN** a guarded directory mirror, deletion or stdin update fails its hash guard
- **THEN** the hint retains `--dir`, the `delete` verb or `--file -` respectively and tells stdin users to supply the input again

### Requirement: Energy editing guidance
Offline Energy help SHALL use ID-free examples, distinguish built-in preferences from dashboards, identify the managed lists, explain statistic IDs and admin requirements, and reserve `energy.yaml`. Warn that apply and push clear omitted managed lists and that `{}` clears all four. Show how to export first, preview removals and check the target.

#### Scenario: Add one consumer
- **WHEN** reading `apply energy --help`
- **THEN** the user can preserve sources and consumers by editing the full `config` from `get energy` and previewing the guarded write before execution

#### Scenario: Stop managing Energy
- **WHEN** reading `sync pull energy --help`
- **THEN** it explains the fixed path, previews and `sync forget energy` without suggesting an ID or dashboard reset

### Requirement: Direct impact previews
`delete` and `apply entity` SHALL accept `--references` only with `--dry-run`. Append `impact` using [projected evidence](../discovery/spec.md#requirement-projected-reference-evidence) for deletions and actual entity ID changes. Inspect deployed consumers, excluding removed documents. Preserve the existing preview object, guards, issues and exit behavior. Findings are advisory; required read failures abort. Help SHALL describe scope, costs and limitations.

#### Scenario: Rename rather than change metadata
- **WHEN** previewing an entity rename with `--references`
- **THEN** inspect the old ID and retain the warning that references are not rewritten; a metadata-only edit adds no impact and performs no additional scan

#### Scenario: Remove an integration
- **WHEN** an integration deletion preview identifies owned entities, removed devices and merely unlinked devices
- **THEN** inspect references to the removed identities only, preserving the original deletion diff

#### Scenario: No accidental opt-in
- **WHEN** using `--references` without `--dry-run` or on another apply kind
- **THEN** reject with `usage_error` before reading input or contacting HA; without `--references` do not scan or add impact

### Requirement: Applicable reference override
`apply` SHALL advertise and accept `--allow-unknown-refs` only for kinds subject to [reference checks](#requirement-reference-checks). Reject unsupported use on either side of the kind with `usage_error` before reading input or connecting. Preserve `sync push` override semantics.

#### Scenario: Unsupported override
- **WHEN** supplying the override for floor, label, helper, component or package, even during preview
- **THEN** fail offline with empty stdout and omit the option from that kind's help

#### Scenario: Supported override
- **WHEN** applying a script with a missing literal target using the override
- **THEN** retain the existing exception for missing targets without bypassing failed reads or validation errors

### Requirement: Disabled and hidden values
`disabled` and `hidden` SHALL be `false` for the default, `true` for a user's choice or `integration` for a restriction the integration set. Null and omission SHALL mean `false`, which lifts either restriction. `true` SHALL replace `integration`. `integration` SHALL be accepted only where it already applies and otherwise fail with `conflict`, because HA cannot restore it. Another value SHALL fail with `usage_error`.

#### Scenario: Enable an entity disabled by default
- **GIVEN** an integration added `sensor.load` disabled
- **WHEN** applying a document with `disabled: false`, or without `disabled`
- **THEN** the preview shows `disabled` changing from `integration`, the write enables the entity, and applying it again is a `noop`

#### Scenario: Back to the integration's choice
- **WHEN** applying `disabled: integration` to an enabled entity
- **THEN** it fails with `conflict` without writing

### Requirement: Restrictions from an owner
An item that is off only because its device or config entry is disabled SHALL count as `false`, because HA enables it together with its owner. Applying `false` SHALL be a `noop`. Help SHALL point to `disabled` in `get` for the reason an item is still off.

#### Scenario: Integration is disabled
- **GIVEN** a config entry is disabled, and with it all of its entities
- **WHEN** applying `disabled: false` to one of them
- **THEN** report `noop` and send nothing to HA

### Requirement: Restart after enabling
When HA says that enabling an item needs a restart, the apply result and the push row SHALL have `restartRequired: true`. Help SHALL say that HA otherwise reloads the integration about 30 seconds later, that the entity is unavailable before that, and that the reload briefly affects the integration's other entities.

#### Scenario: Integration that cannot reload
- **WHEN** enabling an entity whose integration cannot be reloaded
- **THEN** the result has `restartRequired: true` and hactl does not restart HA

### Requirement: Area sensors
`area` SHALL manage `temperatureEntity` and `humidityEntity` as entity references, and null or omission SHALL clear them. When HA refuses an entity that has no state or measures something else, apply SHALL fail with `ha_error` carrying HA's message. `--allow-unknown-refs` SHALL NOT bypass this.

#### Scenario: Set the temperature of a room
- **WHEN** applying an area with `temperatureEntity: sensor.kitchen_temp`
- **THEN** HA uses that sensor for the area, and removing it from the document clears it

#### Scenario: Wrong kind of sensor
- **WHEN** `temperatureEntity` names a humidity sensor
- **THEN** it fails with `ha_error` and leaves the area unchanged
