# dashboard-commands Specification

## Purpose

Lets a person or agent read and safely replace or patch the body of a named Home Assistant dashboard, and restore it from a private backup, without a Git workspace.

## Requirements

### Requirement: Read named dashboards
`hactl get dashboards` SHALL list HA's named dashboards as `{ id, title, mode }` sorted by `id` (the URL path), without SSH. `hactl get dashboards <url-path>` SHALL resolve that exact path in HA's dashboard list, failing with `not_found` if it is absent, and print `{ id, title, mode, hash, config }` with the redacted body, or `bodyAbsent: true` for a storage dashboard HA confirms has no saved body.

#### Scenario: Named dashboard without a body
- **WHEN** HA lists a storage dashboard and reports no saved body for it
- **THEN** the command prints `bodyAbsent: true` instead of failing with `not_found`

#### Scenario: Default dashboard
- **WHEN** the user names a path that is not in HA's dashboard list
- **THEN** it fails with `not_found` and never reads the default dashboard instead

### Requirement: Dashboard evidence
Only HA's "No config found." answer for a listed storage dashboard SHALL establish a missing body; other read failures SHALL be reported as errors, not absence. In HA's recovery mode, reads and writes of dashboard bodies SHALL fail with `ha_error`, since HA hides stored bodies there.

#### Scenario: Recovery mode
- **GIVEN** HA runs in recovery mode
- **WHEN** the user reads a storage dashboard
- **THEN** it fails with `ha_error` rather than reporting a missing body

### Requirement: Dashboard input
`hactl apply dashboard <url-path>` SHALL take exactly one of `--file <path|->` (one YAML 1.2 mapping of JSON-compatible values) or `--patch <path|->` (one JSON Patch array applied to the existing object body); `--delete` SHALL fail with `usage_error`. Input size, nesting, patch length and alias expansion SHALL be bounded. Duplicate keys, custom tags, non-JSON values, failed patch operations, non-mapping results and redaction placeholders SHALL be refused before connecting or saving.

#### Scenario: Include tag
- **WHEN** a dashboard file contains an HA YAML include tag
- **THEN** apply fails with `usage_error` without saving

### Requirement: Compare and check the complete body
The body hash SHALL be the SHA-256 of its canonical JSON. The diff SHALL ignore mapping key order, keep sequence order and keep unknown card keys. The complete desired body SHALL pass the existing check for literal configuration references.

#### Scenario: Patch moves a card
- **WHEN** a valid patch moves a card within a cards array
- **THEN** the move is shown as a change and the complete resulting body is saved

### Requirement: Dashboard preview and guarded save
`--dry-run` SHALL print the redacted operation, live hash or `bodyAbsent`, desired hash, diff and reference issues without saving or writing a backup. A save SHALL require exactly one of `--if-hash <sha256>` or `--if-absent`, the latter only for a confirmed missing body. Immediately before saving, apply SHALL recheck the mode, recovery mode and live state, failing with `conflict` on a mismatch. YAML-mode dashboards SHALL be refused with `conflict`.

#### Scenario: Another editor changed the dashboard
- **WHEN** the live body hash no longer matches `--if-hash`
- **THEN** apply fails with `conflict` and saves nothing

### Requirement: Dashboard backup and read-back
Before saving over an existing body, apply SHALL write a private standalone backup holding the raw body, URL path, context and normalized URL. A matching no-op SHALL save nothing and write no backup. After saving, apply SHALL read the body back and report verified persistence only on a match, without claiming the frontend renders it.

#### Scenario: Read-back differs
- **WHEN** HA acknowledges the save but the read-back body differs
- **THEN** apply fails with `ha_error` naming the backup

### Requirement: Guarded dashboard rollback
`hactl rollback <backup-id>` SHALL accept dashboard backups, bound to their context name, normalized URL and URL path, with a read-only `--dry-run` showing the redacted diff and live hash. A restore SHALL require and recheck `--if-hash <sha256>`, use the save guards and verify by read-back. It SHALL NOT clear a body or change dashboard metadata.

#### Scenario: Change after the rollback preview
- **WHEN** the live body hash differs from `--if-hash` at restore time
- **THEN** rollback fails with `conflict` and restores nothing

### Requirement: Dashboard command help
Help SHALL explain the dashboard list lookup, storage and YAML modes, the excluded default dashboard, both inputs, the preview, guards, backups, recovery mode and that persistence is not rendering. `apply` remains among the commands that can change HA; `get dashboards` only reads.

#### Scenario: Discover the dashboard edit
- **WHEN** the user runs `hactl apply --help`
- **THEN** it describes the dashboard kind, both inputs, the preview and the required live precondition
