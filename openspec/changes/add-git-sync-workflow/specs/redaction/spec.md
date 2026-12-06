# Spec Delta

## ADDED Requirements

### Requirement: Sync review output is redacted and cannot become a deployable export
Sync review output and errors SHALL use shared redaction. Adopt and pull SHALL write a deployable body, and accept a new baseline for it, only when shared redaction would leave the config unchanged. Apply SHALL reject redaction placeholders and SHALL NOT send redacted config to HA. Backups taken by sync apply SHALL follow the guarded apply token and permissions rules.

#### Scenario: Export includes a recognized credential
- **WHEN** an adopt or pull encounters a stored credential that would be redacted
- **THEN** any review output is redacted and no deployable body is written

#### Scenario: Redacted value is used as input
- **WHEN** a desired config contains a redaction placeholder copied from review output
- **THEN** sync rejects it and does not write it to HA
