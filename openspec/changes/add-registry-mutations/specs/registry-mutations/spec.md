# Spec Delta

## ADDED Requirements

### Requirement: Explicit organization and metadata operations
`hactl registry <area|floor|label> <create|update|delete>` SHALL manage organization entries using authenticated HA registry APIs and exact IDs for existing entries. `hactl registry <entity|device> update` SHALL edit explicitly supported metadata (including user-facing name, area and labels where supported); it SHALL NOT create or remove entities or devices. Unspecified fields SHALL be preserved. Unknown references, unsupported fields and invalid operation combinations SHALL fail before a write.

#### Scenario: Move an area to a floor
- **WHEN** a user requests an area update referencing a nonexistent floor
- **THEN** it reports that reference and does not send an update

### Requirement: Plan entity identity changes
Entity updates SHALL support HA's main-entity selection and automatic entity ID assignment when HA exposes the necessary capability. The preview SHALL show the affected entity and any resulting ID change, report collisions or unavailable outcomes, and SHALL NOT claim to rewrite references. An unknown or stale proposed effect SHALL prevent an approved write.

#### Scenario: Automatic ID cannot be resolved
- **WHEN** an automatic entity ID cannot be determined from supported HA behavior without a write
- **THEN** the preview reports it unavailable and no write can be approved

### Requirement: Guard registry mutations and verify persistence
`--dry-run` SHALL report a redacted before/after and relevant known relationship changes without writing. A mutation SHALL require the preview's `--approve <hash>`, bound to the active target, operation, inputs and relevant live registry state. The command SHALL recheck the fingerprint and references immediately before writing. Stale approval SHALL fail with `conflict`. Unknown required delete impact SHALL NOT count as no impact.

#### Scenario: Relationship changes after delete preview
- **WHEN** a new area is assigned to a floor after its delete was previewed
- **THEN** the old approval cannot delete that floor

### Requirement: Record and verify registry changes
Before changing or deleting an existing entry, the command SHALL keep its redacted preimage in a private `0600` local file. A matching no-op SHALL NOT write. Success SHALL require read-back of affected fields or confirmed deletion. A backup does not imply lost IDs or side effects can be restored.

#### Scenario: Registry read-back differs
- **WHEN** HA accepts an update but the affected fields do not reflect the requested change
- **THEN** the command does not report verified persistence and retains the preimage

### Requirement: Registry command effects and help
In addition to the routes classified in `queries`, registry previews SHALL NOT change HA and non-preview registry routes can change it. Help SHALL explain the exact IDs, updatable metadata, required approval, preview coverage, output and recovery limits.

#### Scenario: Discover registry write safeguards
- **WHEN** the user asks for registry mutation help
- **THEN** it documents preview and approval separately from the write.
