# Spec Delta

## Purpose

Lets a person or script find out whether an instance's YAML configuration is valid before applying it, without being able to change the instance.

## ADDED Requirements

### Requirement: Check the configuration
`hactl check` SHALL have the active context's HA check its YAML configuration, as HA would load it on a restart, and print the outcome. It SHALL NOT change the configuration, reload, restart, call a service, use SSH or ask for confirmation. It takes no arguments or flags.

#### Scenario: Valid configuration
- **GIVEN** the instance's configuration is valid and gives no warnings
- **WHEN** the user runs `hactl check`
- **THEN** it prints `{ "valid": true }` and exits with code 0

#### Scenario: Unexpected argument
- **WHEN** the user runs `hactl check automation`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: Missing token
- **GIVEN** the active context has no token
- **WHEN** the user runs `hactl check`
- **THEN** it fails with `token_missing` and opens no connection

### Requirement: Check warnings
When HA reports warnings for a valid configuration, the output SHALL add `warnings` holding HA's warning text. It SHALL be left out when there are none. Warnings SHALL NOT change the exit code.

#### Scenario: Valid with warnings
- **GIVEN** the configuration is valid and HA warns about a deprecated option
- **WHEN** the user runs `hactl check`
- **THEN** it prints `valid` `true` and `warnings` holding HA's text about that option, and exits with code 0

### Requirement: Invalid configuration
When HA reports the configuration invalid, the command SHALL fail with `config_invalid`, its message carrying HA's error text, with standard output empty and a hint to fix the errors and check again. `config_invalid` is a new stable error code.

#### Scenario: Unknown option
- **GIVEN** `configuration.yaml` sets an option the `http` integration does not have
- **WHEN** the user runs `hactl check`
- **THEN** it fails with `config_invalid`, the message names `http` and that option, and standard output is empty

#### Scenario: Chained apply
- **GIVEN** the configuration is invalid
- **WHEN** the user runs `hactl check && hactl call homeassistant.reload_all`
- **THEN** the check exits with code 1 and the service is not called

### Requirement: Admin token
The check SHALL need the token of an admin user. When HA refuses the check to a token it otherwise accepts, the command SHALL fail with `ha_error`, saying the check needs an admin user's token.

#### Scenario: Not an admin
- **GIVEN** the context's token belongs to a user who is not an admin
- **WHEN** the user runs `hactl check`
- **THEN** it fails with `ha_error` saying an admin token is needed, and standard output is empty

### Requirement: Instance without the check
When the instance does not load the `config` integration, which offers the check, the command SHALL fail with `ha_error` saying so, without asking for the check.

#### Scenario: No config integration
- **GIVEN** the instance's loaded components do not include `config`
- **WHEN** the user runs `hactl check`
- **THEN** it fails with `ha_error` naming the `config` integration, and no check is requested

### Requirement: Slow checks
A check that HA does not answer within 60 seconds SHALL fail with `timeout`, saying the check did not finish in time.

#### Scenario: Slow hardware
- **GIVEN** HA does not answer the check within 60 seconds
- **WHEN** the user runs `hactl check`
- **THEN** it fails with `timeout` naming 60 seconds

### Requirement: Check help
`hactl check --help` SHALL say what is checked (the YAML configuration and what it includes, not what is set up in the UI), that nothing is applied, the output and `config_invalid`, the need for an admin token, the time limit, and the redaction limit. It SHALL show how to apply a valid configuration with `hactl call homeassistant.reload_all`, `hactl call <domain>.reload` and `hactl call homeassistant.restart`.

#### Scenario: Help
- **WHEN** the user runs `hactl check --help`
- **THEN** it names `config_invalid`, admin, 60 seconds, `REDACTED`, `homeassistant.reload_all`, `automation.reload` and `homeassistant.restart`
