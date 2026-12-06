# Spec Delta

## ADDED Requirements

### Requirement: Read an explicitly named storage dashboard
`hactl get dashboards <url-path>` SHALL resolve that exact path using authenticated HA metadata, without SSH, and return the redacted body and its canonical SHA-256, or identify a confirmed named storage dashboard without a saved body. It SHALL NOT fall back to a default or use an unsupported, generated, YAML-mode or missing dashboard. A refused, failed or ambiguous read SHALL NOT establish absence.

#### Scenario: Named dashboard without a body
- **WHEN** HA confirms the selected storage dashboard exists but has no saved body
- **THEN** the command reports confirmed absence of the body without reporting absence of the dashboard

### Requirement: Dashboard input and comparison
`hactl apply dashboard <url-path>` SHALL require either `--file <path|->` (one YAML 1.2 mapping of JSON-compatible values) or `--patch <path|->` (one JSON Patch array against an existing body), not `--delete`. Input size, nesting, patch size and alias expansion SHALL be bounded. Duplicate keys, custom tags, non-JSON values, failed patch operations and non-mapping results SHALL be refused.

#### Scenario: Unsupported tag
- **WHEN** a dashboard file contains an HA YAML include tag
- **THEN** apply refuses it without saving

### Requirement: Compare and validate the complete dashboard body
Semantic comparison SHALL ignore mapping key order and preserve sequence order and unknown card keys. The complete desired body SHALL undergo the existing check for known literal configuration references. Redaction placeholders SHALL NOT be sent to HA.

#### Scenario: Patch moves a card
- **WHEN** a valid patch moves an entry in a cards array
- **THEN** the move is shown as a semantic change, and applying it saves the complete resulting body

### Requirement: Dashboard preview and guarded save
`--dry-run` SHALL report the redacted operation, exact live hash or confirmed absence, desired hash, diff and reference issues without saving or writing a backup. A mutating apply SHALL require exactly one of `--if-hash <sha256>` or `--if-absent`. The latter is only for a first whole-body save to a confirmed named writable storage dashboard. Before saving, apply SHALL recheck writability and live state and refuse stale expectations with `conflict`.

#### Scenario: Another editor changes the dashboard
- **WHEN** the body hash no longer matches the reviewed hash
- **THEN** apply refuses without saving or overwriting the newer body

#### Scenario: First save
- **WHEN** a whole-body save is explicitly guarded by confirmed absence
- **THEN** it can save an eligible dashboard without a preimage and does not offer rollback to an empty body

### Requirement: Preserve the dashboard preimage and verify persistence
Before saving over an existing dashboard body, apply SHALL persist a private atomic `0600` standalone backup bound to the active context and normalized URL. It SHALL NOT save or back up a matching no-op. It SHALL verify the body by read-back before reporting persistence, without claiming runtime activation or correct rendering.

#### Scenario: Save is not verified
- **WHEN** HA acknowledges the write but read-back does not match the desired body
- **THEN** apply does not report verified persistence and retains the backup

### Requirement: Guarded dashboard rollback
`hactl rollback <backup-id>` SHALL recognize standalone dashboard backups only, bind the restore to the original context name, normalized URL and exact dashboard path, and support read-only `--dry-run` with a redacted diff and current hash. A restore SHALL require and recheck `--if-hash <sha256>`, use the dashboard save safeguards and verify the restored body by read-back. It SHALL NOT clear a body or create or delete dashboard metadata.

#### Scenario: Change after rollback preview
- **WHEN** HA has a different body hash or no longer confirms the target as writable
- **THEN** rollback does not restore the backup

### Requirement: Dashboard command help
Help SHALL explain standalone inputs, preview, body and backup limits, concurrency guards, output, effects and the distinction between persistence and rendering.

#### Scenario: Discover the standalone edit
- **WHEN** the user asks for help for the dashboard apply route
- **THEN** it describes full-body and patch inputs, the read-only preview and the required live precondition.
