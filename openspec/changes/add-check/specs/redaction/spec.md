# Spec Delta

## ADDED Requirements

### Requirement: Configuration checks are redacted
The errors and warnings of a configuration check SHALL be redacted as free text, wherever hactl prints them: in the `config_invalid` message and in the `warnings` output.

#### Scenario: Configuration error
- **WHEN** HA reports a configuration error quoting `password: hunter2`
- **THEN** the `config_invalid` message shows `password: REDACTED`

#### Scenario: Configuration warning
- **WHEN** HA warns about an option and quotes `https://u:p@host/`
- **THEN** `warnings` shows `https://REDACTED@host/`
