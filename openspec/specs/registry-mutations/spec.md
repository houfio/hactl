# registry-mutations Specification

## Purpose

Lets a person or agent maintain areas, floors, labels and entity and device metadata through HA's registry APIs, with a reviewed preview and a guard against concurrent changes.

## Requirements

### Requirement: Explicit organization and metadata operations
`hactl registry <area|floor|label> <create|update|delete>` SHALL manage those registries, and `hactl registry <entity|device> update` SHALL edit only documented metadata: name, icon, area, labels, aliases and hidden or disabled state where HA supports them. Existing records SHALL be addressed by exact ID. Unspecified fields SHALL be preserved. Unsupported fields and invalid combinations SHALL fail with `usage_error` before connecting.

#### Scenario: Unsupported field
- **WHEN** the user passes a field the registry kind does not support
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: References are checked before writing
Every floor, area and label a request refers to SHALL be checked against the live registries before writing, because HA stores an unknown floor on an area and drops unknown labels without an error. An unknown reference SHALL fail with `not_found` naming it, sending no write.

#### Scenario: Unknown floor on an area
- **WHEN** an area update names a floor that does not exist
- **THEN** it fails with `not_found` naming the floor and sends no update

### Requirement: Entity ID changes
An entity update SHALL accept a new entity ID or `--automatic-id`, which uses the ID HA proposes for the entity's resulting name and area without writing. The preview SHALL show the resulting ID, report a collision or a different domain, and state that references to the old ID are not updated. If HA cannot propose an ID, the preview SHALL report it unavailable and give no approval hash.

#### Scenario: Automatic ID after a rename
- **WHEN** the user previews a new name with `--automatic-id`
- **THEN** the preview shows the entity ID HA proposes for that name

#### Scenario: Collision
- **WHEN** the requested ID is already registered
- **THEN** the preview reports the collision and gives no approval hash

### Requirement: Preview and guarded registry writes
`--dry-run` SHALL print the redacted before and after states and, for a delete, the records it clears, without writing. A write SHALL require `--approve <hash>` from that preview, covering the active target, operation, request and modification times of the target and affected records. The command SHALL recheck the hash and references immediately before writing and fail with `conflict` on a mismatch.

#### Scenario: Relationship changes after a delete preview
- **WHEN** an area is assigned to a floor after the floor's delete was previewed
- **THEN** the old hash fails with `conflict` and the floor is not deleted

### Requirement: Verify registry changes
A matching no-op SHALL send no write. After a write, the command SHALL read the target back, or confirm its absence after a delete, and print `{ operation, kind, id, before, after, affected, verified: true }`. A read-back that does not match the request SHALL fail with `ha_error` naming the differing fields. No local preimage is kept, and the output SHALL NOT suggest that a deleted record can be recreated with its ID.

#### Scenario: Read-back differs
- **WHEN** HA accepts an update but a requested field reads back differently
- **THEN** the command fails with `ha_error` and does not report verified persistence

### Requirement: Registry command effects and help
`registry` routes without `--dry-run` can change HA; previews SHALL NOT. Help SHALL explain exact IDs, the updatable fields per kind, reference checks, entity ID changes and their limits, approval, delete impact and that output is the only record of the previous state.

#### Scenario: Discover the write safeguards
- **WHEN** the user runs `hactl registry --help`
- **THEN** it documents the preview and approval separately from the write
