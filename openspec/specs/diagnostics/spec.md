# diagnostics Specification

## Purpose

Lets a person or AI agent inspect integration health, Repairs issues, YAML configuration validity, and one-shot runtime diagnostic bundles as redacted JSON without changing the instance.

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

### Requirement: Bounded diagnostic lists
`hactl get integrations` and `hactl get repairs` SHALL accept `--limit <n>` (positive integer, keeping the first `n` sorted items) and `--count` (printing `{ "count": <n> }` after filtering). Combining `--limit` with `--count`, using either with `<id>`, or passing a non-positive or non-integer `--limit` SHALL fail with `usage_error` without connecting.

#### Scenario: Count filtered repairs
- **GIVEN** two `critical` repairs and one `warning` repair exist
- **WHEN** the user runs `hactl get repairs --severity critical --count`
- **THEN** it prints `{ "count": 2 }`

#### Scenario: Conflicting list flags
- **WHEN** the user runs `hactl get integrations --limit 5 --count`
- **THEN** it fails with `usage_error` and opens no connection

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

### Requirement: Invalid configuration and check preconditions
When HA reports the configuration invalid, `hactl check` SHALL fail with the new stable error code `config_invalid`, carrying HA's error text, empty stdout, and a hint to fix and check again. A non-admin refusal SHALL fail with `ha_error` saying an admin token is needed; a missing `config` integration SHALL fail with `ha_error` naming `config` without running the check; exceeding 60 seconds SHALL fail with `timeout` naming 60 seconds.

#### Scenario: Chained apply on invalid config
- **GIVEN** `configuration.yaml` sets an unknown option under `http`
- **WHEN** the user runs `hactl check && hactl call homeassistant.reload_all`
- **THEN** `check` fails with `config_invalid` naming `http` and that option, stdout is empty, and the service is not called

#### Scenario: Non-admin token
- **GIVEN** the context's token belongs to a non-admin user
- **WHEN** the user runs `hactl check`
- **THEN** it fails with `ha_error` saying an admin token is needed, and standard output is empty

#### Scenario: Missing config integration
- **GIVEN** the instance's loaded components do not include `config`
- **WHEN** the user runs `hactl check`
- **THEN** it fails with `ha_error` naming `config`, and no check is requested

#### Scenario: Slow hardware
- **GIVEN** HA does not answer the check within 60 seconds
- **WHEN** the user runs `hactl check`
- **THEN** it fails with `timeout` naming 60 seconds

### Requirement: One-shot diagnostic bundle
`hactl diagnose [entity-id]` SHALL collect a read-only, redacted triage bundle without SSH. Given `<entity-id>`, `--device` or `--integration` (mutually exclusive), it prints `{ entity, device, integration, repairs, related, logs }`; with no target it prints `{ unhealthyIntegrations, unavailableEntities, repairs, recentErrors }` capped by `--limit` (default 25). Any refused or unsupported sub-read (`logs`, `repairs`, `integrations`, `related`) is omitted and named in `unavailable`.

#### Scenario: Diagnose one entity
- **GIVEN** `sensor.kitchen_temp` is `unavailable` on integration `zigbee` with a `setup_retry` config entry
- **WHEN** the user runs `hactl diagnose sensor.kitchen_temp`
- **THEN** it prints the entity state, its device, the `zigbee` config entry with `setup_retry`, matching repairs, related resources, and recent `zigbee` log lines

#### Scenario: Non-admin token still gets diagnostics
- **GIVEN** the active token is not an admin and HA refuses Core logs
- **WHEN** the user runs `hactl diagnose sensor.kitchen_temp`
- **THEN** it succeeds with entity, device, integration, repairs and related data, omits `logs`, and lists `"logs"` in `unavailable`

#### Scenario: Integration target when config entries are refused
- **GIVEN** HA refuses `config_entries/get`
- **WHEN** the user runs `hactl diagnose --integration mqtt`
- **THEN** it succeeds without failing `not_found`, omits `integration`, and lists `"integrations"` in `unavailable`

#### Scenario: Conflicting targets
- **WHEN** the user runs `hactl diagnose sensor.kitchen_temp --device 8f3c`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Self-describing help
`hactl get integrations --help`, `hactl get repairs --help`, `hactl check --help` and `hactl diagnose --help` SHALL describe every argument, flag, output shape and read-only guarantee. `check --help` SHALL also name YAML-only scope, `config_invalid`, admin token, 60 seconds, `REDACTED`, and apply examples (`homeassistant.reload_all`, `automation.reload`, `homeassistant.restart`); `diagnose --help` SHALL describe `unavailable` sub-reads and point to `hactl check`.

#### Scenario: Check help
- **WHEN** the user runs `hactl check --help`
- **THEN** it names `config_invalid`, admin, 60 seconds, `REDACTED`, `homeassistant.reload_all`, `automation.reload` and `homeassistant.restart`

#### Scenario: Diagnose help
- **WHEN** the user runs `hactl diagnose --help`
- **THEN** it describes `<entity-id>`, `--device`, `--integration`, `--limit`, `unavailable`, and that it only reads
