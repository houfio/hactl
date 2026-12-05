# diagnostics Specification

## Purpose

Lets a person or AI agent inspect integration health, Repairs issues, Home Assistant configuration validity, and one-shot diagnostic bundles as redacted JSON without changing the instance.

## ADDED Requirements

### Requirement: List and inspect integrations
`hactl get integrations [id]` SHALL read config entries via WebSocket (`config_entries/get`) without SSH and print a JSON array of `{ id, domain, title, state, reason, disabled }` (omitting absent fields, sorted by `id`), or one entry in full adding `source`, `supportsUnload` and `supportsReconfigure`. It SHALL accept `--domain <domain>` and `--status <state>` filters; an unknown `<id>` SHALL fail with `not_found`.

#### Scenario: Filter failed integrations
- **GIVEN** a config entry for `mqtt` has state `setup_error` and `hue` has state `loaded`
- **WHEN** the user runs `hactl get integrations --status setup_error`
- **THEN** it prints only the `mqtt` entry with `state: "setup_error"`

#### Scenario: Unknown integration entry
- **WHEN** the user runs `hactl get integrations nope`
- **THEN** it fails with `not_found` naming `nope`

### Requirement: List and inspect Repairs issues
`hactl get repairs [id]` SHALL call `repairs/list_issues` without SSH and print a sorted JSON array of `{ id, domain, issueId, severity, isFixable, ignored, created, translationKey, translationPlaceholders }` (`id` = `<domain>/<issue_id>`, absent fields omitted). It SHALL accept `--domain` and `--severity <warning|error|critical>`; unknown `<id>` fails with `not_found`, invalid `--severity` fails with `usage_error` without connecting.

#### Scenario: Critical repairs
- **GIVEN** a `critical` repair issue `mqtt/broker_deprecated` exists
- **WHEN** the user runs `hactl get repairs --severity critical`
- **THEN** it prints `mqtt/broker_deprecated` with `severity: "critical"`

### Requirement: Validate Home Assistant configuration
`hactl check` SHALL send `POST /api/config/core/check_config` on the active context without SSH, reloading or restarting. When HA reports `result: "valid"`, it SHALL print `{ "valid": true }` and exit with code 0. When HA reports `result: "invalid"`, it SHALL fail with `ha_error` carrying HA's redacted validation errors, and standard output SHALL be empty.

#### Scenario: Valid config
- **WHEN** HA reports `result: "valid"`
- **THEN** `hactl check` prints `{ "valid": true }` and exits with code 0

#### Scenario: Invalid config
- **GIVEN** HA reports `result: "invalid"` with error `Integration error: bad_key`
- **WHEN** the user runs `hactl check`
- **THEN** it fails with `ha_error` containing `Integration error: bad_key` and standard output is empty

### Requirement: One-shot diagnostic bundle
`hactl diagnose [entity-id]` SHALL collect a read-only, redacted triage bundle without SSH. Given `<entity-id>`, `--device <id>` or `--integration <domain>` (mutually exclusive), it SHALL print `{ entity, device, integration, repairs, related, logs }`; with no target it SHALL print `{ unhealthyIntegrations, unavailableEntities, repairs, recentErrors }` capped by `--limit` (default 25). If HA refuses Core logs to a non-admin token, it SHALL succeed with `logsUnavailable: true`.

#### Scenario: Diagnose one entity
- **GIVEN** `sensor.kitchen_temp` is `unavailable` on integration `zigbee` with a `setup_retry` config entry
- **WHEN** the user runs `hactl diagnose sensor.kitchen_temp`
- **THEN** it prints the entity state, its device, the `zigbee` config entry with `setup_retry`, matching repairs, related resources, and recent `zigbee` log lines

#### Scenario: Non-admin token still gets diagnostics
- **GIVEN** the active token is not an admin
- **WHEN** the user runs `hactl diagnose sensor.kitchen_temp`
- **THEN** it succeeds with entity, device, integration, repairs and related data, and sets `logsUnavailable: true`

#### Scenario: Conflicting targets
- **WHEN** the user runs `hactl diagnose sensor.kitchen_temp --device 8f3c`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Self-describing help
`hactl get integrations --help`, `hactl get repairs --help`, `hactl check --help` and `hactl diagnose --help` SHALL describe every argument, flag, output shape, non-admin log behavior on `diagnose`, and that every command only reads.

#### Scenario: Help
- **WHEN** the user runs `hactl diagnose --help`
- **THEN** it describes `<entity-id>`, `--device`, `--integration`, `--limit`, `logsUnavailable`, and that it only reads
