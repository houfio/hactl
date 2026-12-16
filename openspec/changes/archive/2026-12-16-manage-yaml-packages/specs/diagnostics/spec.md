# Spec Delta

## MODIFIED Requirements

### Requirement: Check the configuration
`hactl check` SHALL have the active context's HA check its YAML configuration as it would load it on restart and print `{ "valid": true }` (adding `warnings` holding HA's warning text when non-empty; with `--strict` non-empty warnings SHALL instead fail `config_invalid`). It SHALL NOT change configuration, reload, restart, call a service, use SSH or accept other arguments/flags (extra args fail with `usage_error` without connecting).

#### Scenario: Valid configuration
- **GIVEN** the instance's configuration is valid and gives no warnings
- **WHEN** running `hactl check`
- **THEN** it prints `{ "valid": true }` and exits with code 0

#### Scenario: Valid with warnings
- **GIVEN** the configuration is valid and HA warns about a deprecated option
- **WHEN** running `hactl check`
- **THEN** it prints `valid` `true` and `warnings` holding HA's text about that option, and exits with code 0

#### Scenario: Unexpected argument
- **WHEN** running `hactl check automation`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: Check help names follow-on actions
- **WHEN** running `hactl check --help`
- **THEN** it names `hactl call homeassistant.reload_all`, `hactl call automation.reload` and `hactl call homeassistant.restart`

#### Scenario: Strict warning
- **WHEN** `check --strict` receives a valid result with a package warning
- **THEN** exit 1 with the warning on stderr and empty stdout, without reloading or restarting
