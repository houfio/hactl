# diagnostics Specification

## Purpose

Lets a person or AI agent inspect integration health, Repairs issues and YAML configuration validity as JSON without changing the instance.

## Requirements

### Requirement: List and inspect integrations
`hactl get integrations [id]` SHALL read config entries via WebSocket (`config_entries/get`) without SSH and print a sorted JSON array of `{ id, domain, title, state, reason, disabled }` (absent fields omitted), or one entry adding `source`, `supportsUnload` and `supportsReconfigure`. It SHALL accept `--domain`, `--status`, and the shared `--limit` / `--count` list flags; unknown `<id>` fails with `not_found`.

#### Scenario: Filter failed integrations
- **GIVEN** a config entry for `mqtt` has state `setup_error` and `hue` has state `loaded`
- **WHEN** the user runs `hactl get integrations --status setup_error`
- **THEN** it prints only the `mqtt` entry with `state: "setup_error"`

#### Scenario: Unknown integration entry
- **WHEN** the user runs `hactl get integrations nope`
- **THEN** it fails with `not_found` naming `nope`

### Requirement: List and inspect Repairs issues
`hactl get repairs [id]` SHALL call `repairs/list_issues` without SSH and print a sorted JSON array of `{ id, domain, issueId, severity, isFixable, ignored, created, translationKey, translationPlaceholders }` (`id` = `<domain>/<issue_id>`, absent fields omitted). It SHALL accept `--domain`, `--severity <warning|error|critical>`, and the shared `--limit` / `--count` list flags; unknown `<id>` fails with `not_found`, invalid `--severity` fails with `usage_error` without connecting.

#### Scenario: Critical repairs
- **GIVEN** a `critical` repair issue `mqtt/broker_deprecated` exists
- **WHEN** the user runs `hactl get repairs --severity critical`
- **THEN** it prints `mqtt/broker_deprecated` with `severity: "critical"`

### Requirement: Check the configuration
`hactl check` SHALL have the active context's HA check its YAML configuration as it would load it on restart and print `{ "valid": true }` (adding `warnings` holding HA's warning text when non-empty; warnings SHALL NOT change the exit code). It SHALL NOT change configuration, reload, restart, call a service, use SSH or accept arguments/flags (extra args fail with `usage_error` without connecting).

#### Scenario: Valid configuration
- **GIVEN** the instance's configuration is valid and gives no warnings
- **WHEN** the user runs `hactl check`
- **THEN** it prints `{ "valid": true }` and exits with code 0

#### Scenario: Valid with warnings
- **GIVEN** the configuration is valid and HA warns about a deprecated option
- **WHEN** the user runs `hactl check`
- **THEN** it prints `valid` `true` and `warnings` holding HA's text about that option, and exits with code 0

#### Scenario: Unexpected argument
- **WHEN** the user runs `hactl check automation`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: Check help names follow-on actions
- **WHEN** the user runs `hactl check --help`
- **THEN** it names `hactl call homeassistant.reload_all`, `hactl call automation.reload` and `hactl call homeassistant.restart`

### Requirement: Invalid configuration and check preconditions
When HA reports the configuration invalid, `hactl check` SHALL fail with `config_invalid`, carrying HA's error text, empty stdout, and a hint to fix and check again. A missing `config` integration SHALL fail with `ha_error` naming `config` without running the check; exceeding 60 seconds SHALL fail with `timeout` naming 60 seconds.

#### Scenario: Chained apply on invalid config
- **GIVEN** `configuration.yaml` sets an unknown option under `http`
- **WHEN** the user runs `hactl check && hactl call homeassistant.reload_all`
- **THEN** `check` fails with `config_invalid` naming `http` and that option, stdout is empty, and the service is not called

#### Scenario: Missing config integration
- **GIVEN** the instance's loaded components do not include `config`
- **WHEN** the user runs `hactl check`
- **THEN** it fails with `ha_error` naming `config`, and no check is requested

#### Scenario: Slow hardware
- **GIVEN** HA does not answer the check within 60 seconds
- **WHEN** the user runs `hactl check`
- **THEN** it fails with `timeout` naming 60 seconds
