# Spec Delta

## MODIFIED Requirements

### Requirement: Self-describing help
`hactl get integrations --help`, `hactl get repairs --help`, `hactl check --help` and `hactl diagnose --help` SHALL describe every argument, flag, output shape and read-only guarantee. `check --help` SHALL also name YAML-only scope, `config_invalid`, admin token, 60 seconds, `REDACTED`, and apply examples (`homeassistant.reload_all`, `automation.reload`, `homeassistant.restart`); `diagnose --help` SHALL describe `unavailable` sub-reads and point to `hactl check` and `hactl traces`.

#### Scenario: Check help
- **WHEN** the user runs `hactl check --help`
- **THEN** it names `config_invalid`, admin, 60 seconds, `REDACTED`, `homeassistant.reload_all`, `automation.reload` and `homeassistant.restart`

#### Scenario: Diagnose help
- **WHEN** the user runs `hactl diagnose --help`
- **THEN** it describes `<entity-id>`, `--device`, `--integration`, `--limit`, `unavailable`, that it only reads, and points to `hactl check` and `hactl traces`
