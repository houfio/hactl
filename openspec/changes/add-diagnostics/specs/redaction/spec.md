# Spec Delta

## MODIFIED Requirements

### Requirement: Everything from the instance is redacted
Every value hactl prints that comes from the instance or its host SHALL be redacted: `get`, `check`, `diagnose` and `call` output, log lines, rendered templates and their warnings, and error messages and hints carrying their text. A hidden part is replaced by `REDACTED`. There SHALL be no way to turn this off. Entity, device, area and service ids are never redacted, except where rendered text holds a secret value within one.

#### Scenario: Error message
- **WHEN** HA rejects a call with a message containing `https://u:p@host/`
- **THEN** the `ha_error` message shows `https://REDACTED@host/`

#### Scenario: State
- **WHEN** an entity's state is a URL with `?token=abc`
- **THEN** `get entities` and `call` print it with `?token=REDACTED`

#### Scenario: Id naming a credential
- **WHEN** the user runs `hactl get entities lock.secret_door`
- **THEN** its `id` is printed unchanged

#### Scenario: Redacted reason in diagnostics
- **GIVEN** a config entry's `reason` contains `https://u:hunter2@broker.example/`
- **WHEN** the user runs `hactl diagnose --integration mqtt`
- **THEN** the printed `reason` shows `https://REDACTED@broker.example/`

## ADDED Requirements

### Requirement: Configuration checks are redacted
The errors and warnings of a configuration check SHALL be redacted as free text, wherever hactl prints them: in the `config_invalid` message and in the `warnings` output.

#### Scenario: Configuration error
- **WHEN** HA reports a configuration error quoting `password: hunter2`
- **THEN** the `config_invalid` message shows `password: REDACTED`

#### Scenario: Configuration warning
- **WHEN** HA warns about an option and quotes `https://u:p@host/`
- **THEN** `warnings` shows `https://REDACTED@host/`
