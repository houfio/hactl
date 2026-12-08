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
`hactl get integrations` and `hactl get repairs` SHALL follow the shared [Bounded lists and counts](../resources/spec.md#requirement-bounded-lists-and-counts) requirement for `--limit` and `--count`.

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

### Requirement: One-shot diagnostic bundle
`hactl diagnose` SHALL collect a read-only, redacted triage bundle without SSH for exactly one of `<entity-id>`, `--device` or `--integration`, printing `{ entity, device, integration, repairs, related, logs }` with `--limit` (default 25) capping `logs`. Without a target it SHALL fail with `usage_error` before connecting, hinting `hactl overview`. A refused or unsupported sub-read is omitted and named in `unavailable`.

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

#### Scenario: No target
- **WHEN** the user runs `hactl diagnose`
- **THEN** it fails with `usage_error`, opens no connection, and the hint names `hactl overview`

### Requirement: Integration diagnostics in the bundle
With `--diagnostics`, `hactl diagnose` SHALL add `diagnostics`: for `--integration`, each matching config entry's diagnostics; for `--device`, the device diagnostics of each of its config entries that supports them. Each item SHALL be `{ entry, domain, data }` plus `issues` when HA returns them, redacted. HA's system information, custom components, manifest and setup times SHALL be left out.

#### Scenario: Matter integration diagnostics
- **WHEN** the user runs `hactl diagnose --integration matter --diagnostics`
- **THEN** the bundle holds `diagnostics` with the Matter config entry's ID, domain and data

#### Scenario: Device diagnostics
- **WHEN** the user runs `hactl diagnose --device 8f3c --diagnostics`
- **THEN** `diagnostics` holds that device's diagnostics from each config entry that supports them

#### Scenario: Entity target
- **WHEN** the user runs `hactl diagnose sensor.kitchen_temp --diagnostics`
- **THEN** it fails with `usage_error`, opens no connection, and the hint names `--device`

### Requirement: Missing diagnostics
An integration or config entry without diagnostics support, or a diagnostics read HA refuses, SHALL be left out and `"diagnostics"` named in `unavailable` without failing the bundle. Without `--diagnostics`, the bundle SHALL NOT read diagnostics.

#### Scenario: Integration without diagnostics
- **GIVEN** an integration offers no diagnostics
- **WHEN** the user runs `hactl diagnose --integration <domain> --diagnostics`
- **THEN** the bundle succeeds without `diagnostics` and lists `"diagnostics"` in `unavailable`

#### Scenario: Non-admin token
- **GIVEN** HA refuses diagnostics to the active token
- **WHEN** the user runs `hactl diagnose --integration matter --diagnostics`
- **THEN** the bundle succeeds without `diagnostics` and lists `"diagnostics"` in `unavailable`
