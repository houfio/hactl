# watch Specification

## Purpose

Lets a person or AI agent stream live Home Assistant state changes or events as redacted NDJSON, with target filters and deterministic stopping conditions so shell-driven agents never hang indefinitely.

## ADDED Requirements

### Requirement: Stream state changes as NDJSON
`hactl watch` without `--event` SHALL subscribe to `state_changed` on the active context's WebSocket without SSH and write one compact JSON object per line to standard output for each matching change: `{ time, id, from, state, attributes, context, parentContext }`. `attributes` SHALL hold only attributes that changed from the old state to the new state (a removed attribute as `null`), and SHALL be omitted when none changed. Absent fields SHALL be omitted.

#### Scenario: State change line
- **GIVEN** `light.kitchen` changes from `off` to `on` with `brightness` 180
- **WHEN** `hactl watch --entity light.kitchen --count 1` is running
- **THEN** it prints one JSON line with `id: "light.kitchen"`, `from: "off"`, `state: "on"`, `attributes: { "brightness": 180 }`, and `context`, and exits with code 0

### Requirement: Target filters
For `state_changed`, `hactl watch` SHALL accept repeatable `--entity`, `--device`, `--domain`, `--area`, `--floor` and `--label`. Unknown entity, device, area, floor or label ids SHALL fail with `not_found` before subscribing. Filters SHALL narrow matching events to entities covered by the given targets. Combining target filters with `--event` SHALL fail with `usage_error` without opening a connection.

#### Scenario: Unknown area filter
- **WHEN** the user runs `hactl watch --area nope`
- **THEN** it fails with `not_found` naming `nope` and prints nothing on standard output

#### Scenario: Target filter with custom event
- **WHEN** the user runs `hactl watch --event call_service --area kitchen`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Arbitrary HA events
With `--event <type>`, `hactl watch` SHALL subscribe to that HA event type and print one redacted JSON line `{ time, event, data, context, parentContext }` per event.

#### Scenario: Custom event stream
- **WHEN** the user runs `hactl watch --event automation_triggered --count 1` and an automation fires
- **THEN** it prints one redacted JSON line with `event: "automation_triggered"` and `data`, then exits with code 0

### Requirement: Bounded waiting (`--count`, `--timeout`, `--until`)
`hactl watch` SHALL accept `--count <n>` (exit 0 after `n` events), `--timeout <duration>` (positive whole number with `s`, `m`, `h` or `d`, matching `logbook`/`history`; exit 0 on expiry, or `timeout` if `--until` was unmet, keeping earlier stdout lines), and `--until <state>` (`state_changed` with a filter only; subscribes first, then reads current states). Invalid durations, or `--until` with `--event` or no filter, fail with `usage_error` without connecting.

#### Scenario: Wait until state reached
- **GIVEN** `cover.garage` is `opening` and transitions to `open` after 3 seconds
- **WHEN** the user runs `hactl watch --entity cover.garage --until open --timeout 10s`
- **THEN** it prints the `open` state line and exits with code 0

#### Scenario: Already in target state
- **GIVEN** `cover.garage` is already `open`
- **WHEN** the user runs `hactl watch --entity cover.garage --until open --timeout 10s`
- **THEN** it prints a line with `id: "cover.garage"` and `state: "open"` and exits with code 0 immediately

#### Scenario: Condition timed out
- **GIVEN** `cover.garage` stays `closed` for 5 seconds
- **WHEN** the user runs `hactl watch --entity cover.garage --until open --timeout 5s`
- **THEN** it fails with `timeout`

### Requirement: Connection loss and closed pipe
While watching, `hactl watch` SHALL keep the WebSocket alive (detecting a silent drop within 60 seconds), exit 0 cleanly if the reader closes standard output, and fail with `unreachable` if HA drops the connection (keeping any lines already printed on standard output). It SHALL NOT reconnect.

#### Scenario: Closed pipe
- **WHEN** the reader of standard output closes the pipe
- **THEN** `hactl watch` exits with code 0 without printing an error

### Requirement: Self-describing help
`hactl watch --help` SHALL describe NDJSON output, every flag (`--event`, `--entity`, `--device`, `--domain`, `--area`, `--floor`, `--label`, `--count`, `--timeout`, `--until`), the already-satisfied behavior of `--until`, how to follow `context` ids across events (linking `hactl logbook --context` and `hactl traces --context` once those commands exist), that without bounds it runs until interrupted, and that it only reads.

#### Scenario: Help
- **WHEN** the user runs `hactl watch --help`
- **THEN** it documents NDJSON output, `--until`, `--timeout`, `--count`, `--event`, and that it only reads
