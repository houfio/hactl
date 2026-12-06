# logbook Specification

## Purpose

Lets a person or script see what happened on an instance over a time window, and what caused it, without being able to change the instance.

## Requirements

### Requirement: Read the logbook
`hactl logbook` SHALL print the logbook entries of the active context for a time window as a JSON array, oldest first. It SHALL NOT use SSH, call a service, need an admin token or change the instance.

#### Scenario: Entries
- **GIVEN** `light.kitchen` was turned on 10 minutes ago
- **WHEN** the user runs `hactl logbook`
- **THEN** it prints an entry for `light.kitchen` with state `on`, and exits with code 0

#### Scenario: Nothing happened
- **WHEN** the window holds no entries
- **THEN** it prints `[]` and exits with code 0

### Requirement: Logbook entries
Each entry SHALL have `time` as an ISO 8601 UTC timestamp and, when HA gives them, `name`, `message`, `entity`, `state`, `domain`, `source`, `context` and `run`. When HA names what caused the entry, the entry SHALL have `cause` with, as given, `event`, `service` (as `<domain>.<service>`), `entity`, `name`, `message`, `state`, `source` and `user`.

#### Scenario: Caused by an automation
- **GIVEN** `automation.hall_light` turned on `light.hall`
- **WHEN** the user runs `hactl logbook --entity light.hall`
- **THEN** the entry for `light.hall` has `cause` naming `automation.hall_light`

#### Scenario: Caused by a service call
- **GIVEN** a user turned on `light.hall` with `light.turn_on`
- **WHEN** the user runs `hactl logbook --entity light.hall`
- **THEN** the entry has `cause` with `service` `light.turn_on` and that user's `user` id

### Requirement: Time window
`--since` and `--until` SHALL each take a duration before now, as a whole number with `s`, `m`, `h` or `d`, or an ISO 8601 date, or date and time. A date and time without an offset is this machine's local time, and a date alone is its local midnight. Without them the window is the last hour, ending now. A value that cannot be read, a start in the future, or a start not before the end SHALL fail with `usage_error` without opening a connection. The end MAY be in the future.

#### Scenario: Duration
- **WHEN** the user runs `hactl logbook --since 2h`
- **THEN** it prints the entries of the last two hours

#### Scenario: Absolute window
- **WHEN** the user runs `hactl logbook --since 2026-01-01T08:00 --until 2026-01-01T09:00`
- **THEN** it prints the entries between those local times

#### Scenario: Unreadable time
- **WHEN** the user runs `hactl logbook --since yesterday`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: Reversed window
- **WHEN** the user runs `hactl logbook --since 1h --until 2h`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: Past start and future end
- **GIVEN** the current time is `2026-01-01T09:00:00Z`
- **WHEN** the user runs `hactl logbook` or `hactl history sensor.kitchen_temp` with `--since 2026-01-01T08:00:00Z --until 2026-01-01T10:00:00Z`
- **THEN** the command accepts the window and queries HA with those endpoints

### Requirement: Filters
`--entity` and `--device` SHALL each be repeatable and limit the entries to those ids. HA matches `--device` only against entries it records with that device, such as device events, not against state changes of the device's entities. `--context <id>` SHALL limit them to entries of that context, such as what one automation run caused. An `--entity` or `--device` that does not exist SHALL fail with `not_found` before the logbook is read.

#### Scenario: Several entities
- **WHEN** the user runs `hactl logbook --entity light.hall --entity light.kitchen`
- **THEN** it prints only entries of those two entities

#### Scenario: One run
- **GIVEN** `hactl traces automation.hall_light last` printed `context` `01ABC`
- **WHEN** the user runs `hactl logbook --context 01ABC`
- **THEN** it prints the entries of that run, such as the automation triggering and the light turning on

#### Scenario: Unknown entity
- **WHEN** the user runs `hactl logbook --entity light.nope`
- **THEN** it fails with `not_found` naming `light.nope`, and the logbook is not read

#### Scenario: Entity without logbook entries
- **GIVEN** `sensor.outside_temperature` has a unit of measurement
- **WHEN** the user runs `hactl logbook --entity sensor.outside_temperature`
- **THEN** it prints `[]`, as HA keeps such sensors out of the logbook

### Requirement: Bound logbook result rows
`hactl logbook --limit <n>` SHALL accept a positive decimal integer no greater than `Number.MAX_SAFE_INTEGER`. It SHALL return at most the newest `n` matching entries in their existing oldest-first order. Invalid bounds SHALL fail with `usage_error` without a network call. Omitting the flag SHALL preserve the existing result.

#### Scenario: Keep newest results in chronological order
- **GIVEN** three matching entries ordered from oldest to newest
- **WHEN** logbook is run with `--limit 2`
- **THEN** it prints the newest two, with the older of the two first

#### Scenario: Invalid bound
- **WHEN** logbook is run with `--limit 0`
- **THEN** it fails with `usage_error` without contacting HA

### Requirement: Slow logbook
When HA does not answer within 10 seconds, the command SHALL fail with `timeout`, with a hint to narrow the window or filter.

#### Scenario: Large window
- **WHEN** the user runs `hactl logbook --since 30d` and HA does not answer within 10 seconds
- **THEN** it fails with `timeout`, and the hint suggests a shorter window or a filter

### Requirement: Logbook help
`hactl logbook --help` SHALL describe every flag, time forms, the default window, output, recorder retention and redaction limits. It SHALL send users to `hactl history` for sensors with a unit of measurement. It SHALL explain that `--context` selects an HA event context, not a hactl connection profile, and show how to use it with `hactl traces`.

#### Scenario: Help
- **WHEN** the user runs `hactl logbook --help`
- **THEN** it names `--since`, `--until`, `--entity`, `--device`, `--context`, the default of one hour, `hactl traces`, `hactl history`, the recorder and the redaction limit
