# watch Specification

## Purpose

Lets a person or AI agent stream live Home Assistant state changes or events as NDJSON, with target filters and deterministic stopping conditions so shell-driven agents never hang indefinitely.

## Requirements

### Requirement: Stream state changes as NDJSON
`hactl watch` without `--event` SHALL subscribe to `state_changed` on the active context's WebSocket without SSH and write one compact JSON object per line to standard output for each matching change: `{ time, id, from, state, attributes, context, parentContext }`. `attributes` SHALL hold only attributes that changed from the old state to the new state (a removed attribute as `null`), and SHALL be omitted when none changed. Absent fields SHALL be omitted.

#### Scenario: State change line
- **GIVEN** `light.kitchen` changes from `off` to `on` with `brightness` 180
- **WHEN** `hactl watch --entity light.kitchen --count 1` is running
- **THEN** it prints one JSON line with `id: "light.kitchen"`, `from: "off"`, `state: "on"`, `attributes: { "brightness": 180 }`, and `context`, and exits with code 0

### Requirement: Target filters
For `state_changed`, `hactl watch` SHALL accept repeatable `--entity`, `--device`, `--domain`, `--area`, `--floor` and `--label`. Unknown entity, device, area, floor or label ids, and a domain with no entities, SHALL fail with `not_found` before subscribing. Filters SHALL narrow events to the union of covered entities, groups and scenes expanding to their members, resolved once at start. Combining target filters with `--event` SHALL fail with `usage_error` without opening a connection.

#### Scenario: Unknown area filter
- **WHEN** the user runs `hactl watch --area nope`
- **THEN** it fails with `not_found` naming `nope` and prints nothing on standard output

#### Scenario: Target filter with custom event
- **WHEN** the user runs `hactl watch --event call_service --area kitchen`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Arbitrary HA events
With `--event <type>`, `hactl watch` SHALL subscribe to that HA event type and print one JSON line `{ time, event, data, context, parentContext }` per event. HA lets only admin tokens subscribe to event types outside its allowlist, which includes `state_changed`.

#### Scenario: Custom event stream
- **WHEN** the user runs `hactl watch --event automation_triggered --count 1` and an automation fires
- **THEN** it prints one JSON line with `event: "automation_triggered"` and `data`, then exits with code 0

#### Scenario: Event type needs admin
- **GIVEN** the token belongs to a non-admin user
- **WHEN** the user runs `hactl watch --event automation_triggered` and HA refuses the subscription
- **THEN** it fails with `ha_error` saying the event type needs an admin token, before printing any line

### Requirement: Connection loss and closed pipe
While watching, `hactl watch` SHALL keep the WebSocket alive (detecting a silent drop within 60 seconds), exit 0 cleanly if the reader closes standard output, and fail with `unreachable` if HA drops the connection (keeping any lines already printed on standard output). It SHALL NOT reconnect.

#### Scenario: Closed pipe
- **WHEN** the reader of standard output closes the pipe
- **THEN** `hactl watch` exits with code 0 without printing an error

### Requirement: Stopping conditions
`hactl watch` SHALL stop with code 0 after `--count <n>` lines or when a covered entity reaches `--until <state>`; it subscribes first, then prints `{ time, id, state, context }` for an entity already in that state. `--timeout` (whole number plus `s`, `m`, `h` or `d`) SHALL end it with code 0, or `timeout` when `--until` is unmet. `--until` without a state filter or with `--event`, and invalid values, SHALL fail with `usage_error` before connecting.

#### Scenario: Wait until state reached
- **GIVEN** `cover.garage` is `opening` and becomes `open` after 3 seconds
- **WHEN** the user runs `hactl watch --entity cover.garage --until open --timeout 10s`
- **THEN** it prints the `open` state line and exits with code 0

#### Scenario: Already in target state
- **GIVEN** `cover.garage` is already `open`
- **WHEN** the user runs `hactl watch --entity cover.garage --until open`
- **THEN** it prints one line with `id: "cover.garage"` and `state: "open"` and exits with code 0

#### Scenario: Condition timed out
- **GIVEN** `cover.garage` stays `closed`
- **WHEN** the user runs `hactl watch --entity cover.garage --until open --timeout 5s`
- **THEN** it fails with `timeout`
