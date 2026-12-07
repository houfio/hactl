# Spec Delta

## ADDED Requirements

### Requirement: Enrolled dashboard ownership and saves
The sync workflow SHALL support a `dashboard` kind keyed by exact URL path, delegating lookup, evidence, comparison, reference checks and verified saves to the standalone dashboard adapter, under the enrolled target, plan approval and private preimage rules. YAML-mode, unlisted and unreadable dashboards, and any dashboard in recovery mode, SHALL be unavailable. Dashboard tombstones SHALL be refused.

#### Scenario: YAML-mode dashboard
- **WHEN** an owned dashboard is in YAML mode
- **THEN** sync reports it unavailable and sends no save

#### Scenario: Storage dashboard without a body
- **WHEN** HA confirms an owned storage dashboard has no saved body
- **THEN** sync distinguishes it from a missing dashboard and may propose a first save guarded by absence

#### Scenario: Body removed in HA
- **WHEN** an owned dashboard's body disappears from HA
- **THEN** sync reports it and neither pulls a deletion nor writes a tombstone

### Requirement: Workspace dashboard bodies
Sync SHALL store and export complete YAML 1.2 dashboard bodies, never patches, following the sync export redaction rule. Three-way planning SHALL use the dashboard adapter's semantic comparison.

#### Scenario: Reformatting versus moving a card
- **WHEN** a dashboard body changes only in comments or mapping key order
- **THEN** the plan shows no change, while reordering views or cards is a change

### Requirement: Enrolled component tree ownership
The sync workflow SHALL support a `custom-component` kind keyed by allowed domain with a relative directory body. It SHALL apply the component adapter's scope and tree checks, refuse overlapping ownership, and bind approval to the captured tree and to the SSH target and config folder recorded at enrollment. A workspace SHALL NOT enable SSH or allow a domain.

#### Scenario: Tree changes after review
- **WHEN** a component file changes locally after the plan was reviewed
- **THEN** approved apply refuses the changed input before dispatch

#### Scenario: Config route changes after enrollment
- **WHEN** the context now resolves to a different SSH target or config folder
- **THEN** sync refuses component operations until re-enrolled

### Requirement: Reconcile components by their manifests
Sync SHALL use the component adapter's manifests, which exclude runtime caches, for baselines, drift and preconditions, with the existing three-way plan and recovery rules. Adopt and pull SHALL NOT overwrite local edits. Plans SHALL show redacted file-level outcomes. A baseline SHALL advance only after a verified change.

#### Scenario: Diverging edits
- **WHEN** an owned component has incompatible live and local edits relative to its baseline
- **THEN** the plan reports divergence and apply does not push it

### Requirement: Refuse component deletions
Sync SHALL refuse component tombstones, missing owned directories, previously present trees now absent in HA, and plans that would remove live files, without inferring or silently reconciling a deletion.

#### Scenario: Live file omitted
- **WHEN** the desired tree omits a file that is still present in HA
- **THEN** sync reports the change as unsupported and does not push it

### Requirement: Preserve restart evidence
Sync SHALL carry a verified component change's restart requirement into apply results and journals, including when a later operation fails. An unresolved dispatch SHALL be recorded as unknown. Sync SHALL NOT check the configuration, reload or restart HA.

#### Scenario: A later operation fails
- **WHEN** a verified component push is followed by a failed operation in the same plan
- **THEN** journal inspection still reports that the verified change requires a restart
