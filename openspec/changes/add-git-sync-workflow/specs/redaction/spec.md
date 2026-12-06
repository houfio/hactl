# Spec Delta

## ADDED Requirements

### Requirement: Sync review is not a deployable export
Sync review, journals and errors SHALL use shared redaction. Adopt and pull SHALL write a deployable body and accept its baseline only when shared redaction would leave the body unchanged. This rule SHALL NOT be presented as a guarantee that the export is safe to commit. Sync apply SHALL reject redaction placeholders in a desired body and SHALL NOT submit redacted review data to HA.

#### Scenario: Export includes a recognized credential
- **WHEN** adopt or pull encounters a config that shared redaction would alter
- **THEN** review output is redacted and neither a deployable body nor a baseline is written

#### Scenario: Redacted value is used as input
- **WHEN** a desired config contains a redaction placeholder copied from review output
- **THEN** sync rejects the config and does not write it to HA
