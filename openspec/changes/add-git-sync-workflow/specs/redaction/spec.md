# Spec Delta

## ADDED Requirements

### Requirement: Sync review output is redacted and cannot become a deployable export
Sync review output and errors SHALL use shared redaction. If a config requires redaction, adopt and pull SHALL NOT create a deployable body or accept a new baseline for it. Apply SHALL reject redaction placeholders and SHALL NOT send redacted config to HA. Private backups SHALL follow the guarded apply token and permissions rules.

#### Scenario: Export includes a recognized credential
- **WHEN** an adopt or pull encounters a stored credential that would be redacted
- **THEN** any review output is redacted and no deployable body is written

#### Scenario: Redacted value is used as input
- **WHEN** a desired config contains a redaction placeholder copied from review output
- **THEN** sync rejects it and does not write it to HA
