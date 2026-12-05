# history Specification

## Purpose

Lets a person or AI agent read compact, redacted state history for one or more entities over a bounded time window, covering continuous sensors that Home Assistant excludes from the logbook, without changing the instance.

## ADDED Requirements

### Requirement: Read entity state history
`hactl history <entity-id>...` SHALL call `history/history_during_period` on the active context without SSH, admin privileges, or instance mutation, rejecting unknown ids with `not_found` before querying. By default it SHALL request significant changes only without attributes, printing compact JSON per entity oldest first. `--all-changes` SHALL include all changes, `--attributes` SHALL include redacted attributes, and `--limit <n>` SHALL cap points per entity.

#### Scenario: Compact default history
- **GIVEN** `sensor.kitchen_temp` has 20 recorded changes in the last hour
- **WHEN** the user runs `hactl history sensor.kitchen_temp`
- **THEN** it prints significant state changes oldest first without attributes and exits with code 0

#### Scenario: Unknown entity
- **WHEN** the user runs `hactl history sensor.nope`
- **THEN** it fails with `not_found` naming `sensor.nope` without calling `history/history_during_period`

#### Scenario: Include attributes
- **WHEN** the user runs `hactl history sensor.kitchen_temp --attributes --limit 5`
- **THEN** it prints at most 5 redacted state entries including attributes

### Requirement: Time window and timeout
`hactl history` SHALL accept the same `--since` and `--until` time-window flags as `hactl logbook` (durations `s|m|h|d`, local `YYYY-MM-DD`, ISO 8601, defaulting to the last hour). Invalid, future, or reversed windows SHALL fail with `usage_error` without opening a connection. When HA does not answer within 10 seconds, it SHALL fail with `timeout` with a hint to narrow the window or entity list.

#### Scenario: Reversed window
- **WHEN** the user runs `hactl history sensor.kitchen_temp --since 1h --until 2h`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: Slow history query
- **WHEN** HA does not answer `history/history_during_period` within 10 seconds
- **THEN** it fails with `timeout` and the hint suggests narrowing the window or entities

### Requirement: History help
`hactl history --help` SHALL describe `<entity-id>...`, `--since`, `--until`, `--all-changes`, `--attributes`, `--limit`, the 1-hour default, that it covers continuous sensors omitted from `hactl logbook`, that it only reads, and what redaction cannot catch.

#### Scenario: Help
- **WHEN** the user runs `hactl history --help`
- **THEN** it names `--since`, `--until`, `--all-changes`, `--attributes`, `--limit`, `hactl logbook`, and the redaction limit
