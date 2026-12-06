# Spec Delta

## ADDED Requirements

### Requirement: Enrolled component tree ownership
The Git sync workflow SHALL accept a `custom-component` kind keyed by allowed domain, with a relative directory body. In addition to the existing enrollment and workspace checks, it SHALL apply the standalone adapter's trusted scope and tree validation, refuse overlapping ownership paths, and bind approval to the complete captured tree and enrolled SSH target and config view. A workspace SHALL NOT enable SSH or authorize a domain.

#### Scenario: Approved tree changes locally
- **WHEN** a component file is changed after plan review
- **THEN** approved apply refuses the changed input before dispatch

#### Scenario: Config view changes after enrollment
- **WHEN** the trusted context now resolves to a different SSH target or config view
- **THEN** sync refuses component operations until explicitly re-enrolled

### Requirement: Reconcile components by their file manifests
Sync SHALL use the standalone adapter for scoped reads, import/export eligibility, guarded writes and read-back, with the existing three-way plan and private recovery rules. Adopt and pull SHALL NOT overwrite local edits. Plans SHALL show redacted file-level outcomes. A written component's baseline SHALL advance only after a verified live change.

#### Scenario: HA-side edit diverges from local work
- **WHEN** an enrolled component has incompatible live and local edits relative to its baseline
- **THEN** planning reports divergence and apply does not push that component

### Requirement: Refuse component deletions
Sync SHALL refuse component tombstones, missing owned directories, formerly present remote trees now absent and plans requiring live file removals. It SHALL NOT infer a deletion or silently reconcile those cases.

#### Scenario: Remote file omitted
- **WHEN** the desired workspace tree omits a file that is still present on HA
- **THEN** sync reports that the proposed change is unsupported and does not push it

### Requirement: Preserve restart evidence without activation
Sync SHALL carry verified component restart requirements in apply results and journals, including verified changes before a later failure. An unresolved dispatch SHALL be recorded as unknown, not as a verified change. Sync SHALL NOT run config check, reload or restart HA.

#### Scenario: A later operation fails
- **WHEN** a verified component push is followed by a failed operation in the same plan
- **THEN** journal inspection still reports that the verified component change requires restart.
