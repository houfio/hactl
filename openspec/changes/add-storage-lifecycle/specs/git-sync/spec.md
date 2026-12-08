# Spec Delta

## MODIFIED Requirements

### Requirement: Enrolled dashboard ownership and saves
The sync workflow SHALL support a `dashboard` kind keyed by exact URL path, delegating lookup, evidence, comparison, reference checks, creates, saves and deletes to the standalone dashboard adapter, under the enrolled target, plan approval and private preimage rules. YAML-mode and unreadable dashboards, and any dashboard in recovery mode, SHALL be unavailable. An unlisted dashboard SHALL count as confirmed absent, and tombstones SHALL follow the general delete rule.

#### Scenario: YAML-mode dashboard
- **WHEN** an owned dashboard is in YAML mode
- **THEN** sync reports it unavailable and sends no save

#### Scenario: Storage dashboard without a body
- **WHEN** HA confirms an owned storage dashboard has no saved body
- **THEN** sync distinguishes it from a missing dashboard and may propose a first save guarded by its hash

#### Scenario: Body removed in HA
- **WHEN** an owned dashboard is still listed but its body disappears from HA
- **THEN** sync reports it and neither pulls a deletion nor writes a tombstone

#### Scenario: New owned dashboard
- **GIVEN** a new manifest entry names an unlisted URL path that no panel uses
- **WHEN** the user plans and applies
- **THEN** the approved plan creates the dashboard with its metadata and body and verifies both

#### Scenario: Path served by a panel
- **WHEN** a new owned dashboard's URL path is served by a built-in panel or YAML-mode dashboard
- **THEN** the plan reports a conflict and proposes no create

#### Scenario: Owned dashboard deleted in HA
- **WHEN** an owned dashboard disappears from HA's list and the user pulls it with `--accept-deletion`
- **THEN** sync writes a tombstone for it and advances the baseline without changing HA

#### Scenario: Approved tombstone
- **GIVEN** an owned, baselined dashboard's entry is replaced by a tombstone
- **WHEN** the approved plan is applied
- **THEN** sync backs it up as a private preimage, deletes it and verifies it is no longer listed

### Requirement: Workspace dashboard bodies
Sync SHALL store and export complete YAML 1.2 dashboard bodies, never patches, and the dashboard's `title`, `icon`, `sidebar` and `requireAdmin` in a required `meta` block on its manifest entry. Adopt and pull SHALL write both. Three-way planning SHALL compare metadata and body together using the dashboard adapter's semantic comparison.

#### Scenario: Reformatting versus moving a card
- **WHEN** a dashboard body changes only in comments or mapping key order
- **THEN** the plan shows no change, while reordering views or cards is a change

#### Scenario: Title changed in HA
- **GIVEN** an owned dashboard's local entry matches its baseline
- **WHEN** its title is changed in HA and the user pulls it
- **THEN** only the entry's `meta.title` and the baseline change, and the body file is untouched

#### Scenario: Entry without meta
- **WHEN** a dashboard manifest entry has no `meta` block
- **THEN** planning fails without an HA write

## ADDED Requirements

### Requirement: Enrolled helper ownership
The sync workflow SHALL support a `helper` kind keyed by `<domain>.<id>` with JSON body files, delegating reads, normalization, guards, creates, replacements and deletes to the standalone helper adapter under the enrolled target, plan approval and private preimage rules. YAML-defined helpers SHALL be unavailable. Tombstones SHALL follow the general delete rule.

#### Scenario: New owned helper
- **GIVEN** a new manifest entry names a helper that HA does not list and no YAML helper uses
- **WHEN** the user plans and applies
- **THEN** the approved plan creates it with the requested ID and verifies it

#### Scenario: Default filled by HA
- **WHEN** the local body omits a setting that HA stores with its default value
- **THEN** the plan shows no drift for that helper

#### Scenario: YAML-defined helper
- **WHEN** an owned ID belongs to a YAML-defined helper
- **THEN** sync reports it unavailable and proposes no write
