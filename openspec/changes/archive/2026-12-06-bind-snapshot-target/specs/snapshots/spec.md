# Spec Delta

## MODIFIED Requirements

### Requirement: Capture an instance snapshot
`hactl snapshot` SHALL read the active context over WebSocket without SSH and produce redacted JSON `{ schemaVersion: 2, capturedAt, targetFingerprint, scope, entities, devices, areas, floors, labels }` with lists sorted by ID. It SHALL print the snapshot to stdout unless `--out <path>` is supplied, in which case it SHALL write atomically and print `{ path, counts }`.

#### Scenario: Snapshot to stdout
- **WHEN** the user runs `hactl snapshot`
- **THEN** it prints a redacted version-2 snapshot that contains capture time, target fingerprint, scope and resource lists

#### Scenario: Snapshot to file
- **WHEN** the user runs `hactl snapshot --out /tmp/before.json`
- **THEN** it atomically writes the snapshot and prints its path and counts

### Requirement: Diff live instance against a snapshot
`hactl diff <path>` (`-` for stdin) SHALL reject invalid, missing and version-1 snapshots with `usage_error` before connecting. It SHALL fetch the active context under the recorded scope and print `{ changed, entities, devices, areas, floors, labels }`, omitting empty sections and listing non-empty `added` and `removed` (full items) and `changed` (`{ id, changes }`). Identical state prints `{ "changed": false }`.

#### Scenario: No changes
- **WHEN** a valid snapshot matches both the target and live state
- **THEN** diff prints `{ "changed": false }` and exits with code 0

#### Scenario: State and attribute changed
- **WHEN** a resource's live state or captured attribute differs
- **THEN** diff reports the before and after field values

#### Scenario: Invalid snapshot file
- **WHEN** the snapshot is malformed, missing or from version 1
- **THEN** diff fails with `usage_error` without opening a connection

## ADDED Requirements

### Requirement: Snapshot target provenance
`targetFingerprint` SHALL be a deterministic fingerprint of the selected context name and normalized URL, storing neither raw field nor credentials. Diff SHALL validate this field and fail with `conflict` before contacting HA when the current target differs, unless `--cross-instance` is supplied. Provenance SHALL NOT count as a changed field.

#### Scenario: Wrong current target
- **GIVEN** a snapshot was captured against a different named context or URL
- **WHEN** diff runs without `--cross-instance`
- **THEN** it fails with `conflict` before contacting HA

#### Scenario: Deliberate comparison
- **WHEN** a valid version-2 snapshot is diffed against a different target with `--cross-instance`
- **THEN** the normal scoped resource diff runs and reports resource changes only
