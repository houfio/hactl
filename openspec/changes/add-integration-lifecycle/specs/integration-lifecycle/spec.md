# Spec Delta

## ADDED Requirements

### Requirement: Reload an exact config entry
`hactl integration reload <entry-id>` SHALL locate the exact entry from the active context and invoke the supported HA reload operation without SSH. Missing or unsupported entries SHALL fail without a lifecycle request. The result SHALL distinguish the request's acceptance, observed entry state and unverified outcome; acceptance alone SHALL NOT be reported as successful loading. The command SHALL NOT restart HA.

#### Scenario: Accepted reload still loading
- **WHEN** HA accepts a reload but the observed entry is still loading
- **THEN** the command reports the separately observed state without claiming a healthy reload

### Requirement: Review and approve config-entry removal
`hactl integration delete <entry-id> --dry-run` SHALL show a redacted preview of the exact entry, known affected devices and entities, available setting references and HA removal constraints without changing HA. It SHALL state the inventory limits and distinguish unavailable inputs from an empty result. Only a preview with required impact data available SHALL provide an approval hash.

#### Scenario: Partial impact data
- **WHEN** HA refuses a relationship read necessary to establish the removal impact
- **THEN** the preview names the unavailable data and cannot authorize deletion

### Requirement: Guard and verify config-entry removal
Delete SHALL require a preview's `--approve <hash>` bound to the active target, entry, observable entry state and reviewed impact. It SHALL reread those inputs before dispatch and refuse stale approval with `conflict`. It SHALL verify removal through the entry API, not treat an unavailable read as proof of removal, and SHALL NOT promise rollback.

#### Scenario: Impact changes after approval
- **WHEN** a new device appears in the removal impact after review
- **THEN** the old approval fails without invoking delete

### Requirement: Integration lifecycle effects and help
In addition to the routes classified in `queries`, delete preview SHALL NOT change HA; reload and approved delete can change it. Help SHALL cover exact entry IDs, preview scope, approval, uncertainty in reload and impact, and irreversible removal.

#### Scenario: Discover lifecycle actions
- **WHEN** the user asks for root or integration command help
- **THEN** it distinguishes integration lifecycle actions from read-only integration inspection.
