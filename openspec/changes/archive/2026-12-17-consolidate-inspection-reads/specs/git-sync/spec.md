# Spec Delta

## ADDED Requirements

### Requirement: Bounded inspection reads
During one ordinary `sync status`, `check --workspace` or `sync push` preflight, hactl SHALL request each required full registry list, shared dashboard inventory and dashboard recovery-mode configuration at most once per identical query. Do not fetch an inventory solely to share it. Distinct bodies, extended records, validation inputs and filtered queries are not interchangeable. Required read errors still abort without partial results.

#### Scenario: Many items in one registry
- **WHEN** inspecting multiple managed devices and areas, including references to the same inventories
- **THEN** request each required list once and preserve individual item results, sorted output and conflict decisions

#### Scenario: Separate dashboard bodies
- **WHEN** two stored dashboards have different configurations
- **THEN** inspect both bodies independently while sharing the list and recovery-mode check; a failed required body read does not become a missing dashboard

#### Scenario: Scope isolation
- **WHEN** inspecting one selected item without impact analysis
- **THEN** do not enumerate unrelated inventories, read package configuration or open SSH unless needed for that item

### Requirement: Inspection freshness boundaries
Inspection results SHALL NOT cross command invocations or substitute for [stale-plan checks](#requirement-stale-plans), post-create resolution or write verification. No persistent state may be required to share inspection reads.

#### Scenario: Write accepted without the expected result
- **WHEN** HA acknowledges a write but fresh read-back differs from the requested state
- **THEN** fail verification without advancing the failed item's lock, even when inspection already read the registry

#### Scenario: Registration after preflight
- **WHEN** a provider creates an entity that was absent during inspection
- **THEN** deferred processing sees the new registration rather than reusing the earlier absence

### Requirement: Bounded package discovery
For a supported configured layout with N package files, a successful deployed reference scan SHALL use at most N + 2 SSH invocations for package discovery and content reads. Preserve existing layout, path, file type, size and change checks. Reuse of layout information MUST NOT authorize a read after the configuration changes.

#### Scenario: Layout changes after listing
- **WHEN** the configuration changes between listing packages and reading a selected file
- **THEN** abort the scan without returning partial matches, following a replacement include or resolving secrets

#### Scenario: Unavailable sources
- **WHEN** SSH is not configured or a package layout is unsupported
- **THEN** retain the existing [reference source selection](../discovery/spec.md#requirement-reference-source-selection) coverage rules, distinguishing omissions from failed reads
