# logbook Specification

## Purpose

Lets a person or script see what happened on an instance over a time window, and what caused it, without being able to change the instance.

## Requirements

### Requirement: Print logbook entries
`hactl logbook` SHALL print the logbook entries of the time window as a JSON array, oldest first, each with an ISO 8601 UTC `time` and the fields HA gives (`name`, `message`, `entity`, `state`, `context` and others), plus `cause` when HA names what caused it, with services as `<domain>.<service>`. `--limit <n>` SHALL keep the newest `n`. It SHALL NOT need an admin token or change the instance; help SHALL point to `hactl history` for sensors with a unit.

#### Scenario: Caused by an automation
- **GIVEN** `automation.hall_light` turned on `light.hall`
- **WHEN** the user runs `hactl logbook --entity light.hall`
- **THEN** the entry for `light.hall` has `cause` naming `automation.hall_light`

#### Scenario: Keep the newest
- **GIVEN** three matching entries
- **WHEN** the user runs `hactl logbook --limit 2`
- **THEN** it prints the newest two, the older of the two first

### Requirement: Filters
`--entity` and `--device` SHALL each be repeatable and limit the entries to those ids. HA matches `--device` only against entries it records with that device, such as device events, not against state changes of the device's entities. `--context <id>` SHALL limit them to entries of that HA event context, such as what one automation run caused; it is not a hactl profile. An `--entity` or `--device` that does not exist SHALL fail with `not_found` before the logbook is read.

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
