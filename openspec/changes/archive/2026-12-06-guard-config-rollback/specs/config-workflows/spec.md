# Spec Delta

## MODIFIED Requirements

### Requirement: Rollback from local backup
`hactl rollback <backup-id>` SHALL read a standalone apply backup and check its context name and normalized URL. A missing backup SHALL fail with `not_found`; a target mismatch SHALL fail with `usage_error` before connecting. Read-only `--dry-run` SHALL show the exact live canonical hash (`currentHash`) or confirmed absence (`currentAbsent: true`) with a redacted diff that preserves credential changes. A successful restore SHALL verify persistence by read-back.

#### Scenario: Rollback restores previous config
- **GIVEN** the backup matches the active context and URL, and the live config still has the hash the user reviewed
- **WHEN** the user runs rollback with that hash
- **THEN** rollback restores the saved config and prints the verified read-back hash

#### Scenario: Cross-context or URL-mismatch rollback rejected
- **WHEN** the active context name or normalized URL differs from the backup's
- **THEN** rollback fails with `usage_error` without making a network call

#### Scenario: Webhook ID change remains visible in the redacted preview
- **GIVEN** the backup and the live config differ only in a webhook ID
- **WHEN** the user previews the rollback
- **THEN** the diff shows the changed field with both values redacted

## ADDED Requirements

### Requirement: Restore requires a fresh live precondition
A mutating rollback SHALL require exactly one of `--if-hash <sha256>` or `--if-absent` and recheck the expectation immediately before writing. Neither option SHALL be accepted with `--dry-run`. Unavailable reads, including generic HTTP 404 responses, SHALL NOT count as absence. A stale expectation or a YAML-defined config key collision SHALL fail with `conflict` without writing.

#### Scenario: Newer edit after reviewing restore
- **WHEN** the supplied live expectation no longer matches the config
- **THEN** rollback fails with `conflict` and leaves the newer value intact

#### Scenario: Missing body versus unavailable
- **WHEN** `--if-absent` is given but the adapter cannot establish absence
- **THEN** rollback refuses without writing

#### Scenario: Restoring over a renamed YAML-defined script is refused
- **GIVEN** a live YAML-defined script has the backup's config key and a renamed entity ID
- **WHEN** the editor config is absent and the user attempts rollback with `--if-absent`
- **THEN** rollback fails with `conflict` without writing
