# Spec Delta

## MODIFIED Requirements

### Requirement: Push operations
`hactl sync push` SHALL plan one `hactl apply` per managed item in scope (all by default, one for targeted push), subject to existing kind protections and conflict checks:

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

### Requirement: Push checks before writing
Before its first write, push SHALL parse every selected file and run every check `apply` runs before writing (config validation, references, YAML-defined collisions, dashboard paths, component removal blocked by an integration entry). Use only providers in the selected plan to adjust live targets. Any failure SHALL stop push before writing anything. `--allow-unknown-refs` SHALL apply only to missing references in that plan.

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

## ADDED Requirements

### Requirement: Exact push target
`sync push <kind> [id]` SHALL accept exactly one syncable item using targeted pull identity rules, no ID for singletons. Reject unsupported kinds, wrong arity and invalid IDs offline with `usage_error`. Resolve only its safe path and lock entry before item reads. Fail `not_found` without HA access if neither file nor entry exists in a valid workspace. Preview and execution SHALL keep their existing JSON shapes and safety checks.

#### Scenario: Unrelated work
- **GIVEN** a malformed dashboard file, an unrelated remote edit and an independent changed automation
- **WHEN** previewing and pushing only the automation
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
