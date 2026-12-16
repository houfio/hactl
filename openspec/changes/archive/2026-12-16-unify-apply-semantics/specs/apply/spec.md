# Desired state

## ADDED Requirements

### Requirement: Complete managed documents
`apply` and `sync push` SHALL interpret the same valid document as the same complete managed state. Omitted optional fields clear or take documented defaults, never inherit live values. Reject missing required fields, unsupported managed keys and unrepresentable changes before writing. Preserve HA-owned bookkeeping and identity unless an explicit supported operation changes identity. Preview all resulting removals and resets.

#### Scenario: Different starting states
- **WHEN** the same document is applied to two compatible records with different optional metadata
- **THEN** their managed forms converge, unrelated HA-owned data remains intact and repeating the write is a no-op

#### Scenario: Transport accepts only patches
- **WHEN** HA would retain an omitted field if not explicitly cleared
- **THEN** send its reset value or reject the change; never report success while the old managed value remains

## MODIFIED Requirements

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
`entity` and `device` SHALL replace only writable metadata: `name`, `area`, `labels`, `disabled`, plus `icon`, `aliases`, `hidden` for entities. Omitted or null fields clear user overrides, lists to `[]` and flags to false. Neither kind can be created. Standalone `entityId` explicitly renames an entity; omission keeps its ID. Preview SHALL warn that references are not updated.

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
- **WHEN** exporting and updating unrelated metadata on an entity hidden or disabled by HA rather than a user
- **THEN** omit those reasons from user settings, never send a reset for them and reject attempts to take ownership with `conflict`
