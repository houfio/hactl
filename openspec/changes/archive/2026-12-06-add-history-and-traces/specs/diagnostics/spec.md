# Spec Delta

## MODIFIED Requirements

### Requirement: Self-describing help
`get integrations`, `get repairs`, `check` and `diagnose` help SHALL describe all arguments, flags, outputs and read-only behavior. `check` help SHALL cover YAML-only scope, `config_invalid`, admin token, 60 seconds, `REDACTED` and apply examples (`homeassistant.reload_all`, `automation.reload`, `homeassistant.restart`). `diagnose` help SHALL cover `unavailable` sub-reads and point to `hactl check`, `hactl related` and `hactl traces`.

#### Scenario: Check help
- **WHEN** the user runs `hactl check --help`
- **THEN** it names `config_invalid`, admin, 60 seconds, `REDACTED`, `homeassistant.reload_all`, `automation.reload` and `homeassistant.restart`

#### Scenario: Diagnose help
- **WHEN** the user runs `hactl diagnose --help`
- **THEN** it describes `<entity-id>`, `--device`, `--integration`, `--limit`, `unavailable`, that it only reads, and points to `hactl check`, `hactl related` and `hactl traces`
