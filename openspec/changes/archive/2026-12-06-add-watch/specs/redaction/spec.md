# Spec Delta

## ADDED Requirements

### Requirement: Watch streams are redacted line by line
Every NDJSON line printed by `hactl watch` (state values, changed attributes, event payloads, and error messages) SHALL be redacted under the shared redaction rules before writing, with no way to turn redaction off.

#### Scenario: Redacted password state in watch
- **GIVEN** `input_text.alarm` has `mode: "password"` and changes to `hunter2`
- **WHEN** `hactl watch --entity input_text.alarm --count 1` observes the change
- **THEN** the emitted NDJSON line shows `state: "REDACTED"`
