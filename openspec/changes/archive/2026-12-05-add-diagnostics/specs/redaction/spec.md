# Spec Delta

## ADDED Requirements

### Requirement: Diagnostics outputs are redacted
`hactl get integrations`, `hactl get repairs` and `hactl diagnose` SHALL redact all instance-derived values (entry titles, error reasons, repair placeholders, related data, log lines and error messages) under the shared redaction rules, with no way to turn redaction off.

#### Scenario: Redacted reason in diagnostics
- **GIVEN** a config entry's `reason` contains `https://u:hunter2@broker.example/`
- **WHEN** the user runs `hactl diagnose --integration mqtt`
- **THEN** the printed `reason` shows `https://REDACTED@broker.example/`

### Requirement: Configuration checks are redacted
The errors and warnings of a configuration check SHALL be redacted as free text, wherever hactl prints them: in the `config_invalid` message and in the `warnings` output.

#### Scenario: Configuration error
- **WHEN** HA reports a configuration error quoting `password: hunter2`
- **THEN** the `config_invalid` message shows `password: REDACTED`

#### Scenario: Configuration warning
- **WHEN** HA warns about an option and quotes `https://u:p@host/`
- **THEN** `warnings` shows `https://REDACTED@host/`
