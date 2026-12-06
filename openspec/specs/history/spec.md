# history Specification

## Purpose

Lets a person or AI agent read compact, redacted state history for one or more entities over a bounded time window, covering continuous sensors that Home Assistant excludes from the logbook, without changing the instance.

## Requirements

### Requirement: Read entity state history
`hactl history <entity-id>...` SHALL call `history/history_during_period` without SSH or an admin token, rejecting unknown ids with `not_found` before querying. It SHALL print a JSON array of `{ id, changes: [{ time, state, attributes? }] }` (ISO 8601 UTC `time`, oldest first), with only significant changes and no attributes by default. `--all-changes` adds attribute-only changes, `--attributes` adds each change's attributes, and `--limit <n>` keeps the newest `n` per entity.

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
`hactl history` SHALL follow the [logbook time-window rules](../logbook/spec.md#requirement-time-window) for `--since` and `--until`, including validation and defaults. When HA does not answer within 10 seconds, it SHALL fail with `timeout` with a hint to narrow the window or entity list.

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
