# watch Specification

## Purpose

Lets a person or AI agent stream live Home Assistant state changes or events as redacted NDJSON, with target filters and deterministic stopping conditions so shell-driven agents never hang indefinitely.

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
With `--event <type>`, `hactl watch` SHALL subscribe to that HA event type and print one redacted JSON line `{ time, event, data, context, parentContext }` per event. HA lets only admin tokens subscribe to event types outside its allowlist, which includes `state_changed`; when HA refuses the subscription to a token it otherwise accepts, the command SHALL fail with `ha_error`, saying that event type needs an admin user's token.

#### Scenario: Custom event stream
- **WHEN** the user runs `hactl watch --event automation_triggered --count 1` and an automation fires
- **THEN** it prints one redacted JSON line with `event: "automation_triggered"` and `data`, then exits with code 0

#### Scenario: Event type needs admin
- **GIVEN** the token belongs to a non-admin user
- **WHEN** the user runs `hactl watch --event automation_triggered` and HA refuses the subscription
- **THEN** it fails with `ha_error` saying the event type needs an admin token, before printing any line

### Requirement: Bounded waiting (`--count`, `--timeout`, `--until`)
`hactl watch` SHALL stop successfully after `--count <n>` printed lines or when any covered entity reaches `--until <state>`, whichever comes first. `--until` requires a state filter, and SHALL subscribe before checking current states. `--timeout` takes a positive whole number plus `s`, `m`, `h` or `d`; on expiry, fail with `timeout` if `--until` is unmet, otherwise exit 0. Invalid durations or `--until` with `--event` or no filter SHALL fail with `usage_error` before connecting.

#### Scenario: Count is reached first
- **WHEN** `hactl watch --entity cover.garage --count 1 --until open` sees a transition to `opening` before `open`
- **THEN** it prints the `opening` event and exits with code 0 without waiting for `open`

#### Scenario: Target state is reached first
- **WHEN** `hactl watch --entity cover.garage --count 3 --until open` sees a transition to `open` on its first event
- **THEN** it prints that event and exits with code 0 without waiting for more events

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

### Requirement: Already in the target state
When the current-state check finds a covered entity already in the `--until` state, `hactl watch` SHALL print one line `{ time, id, state, context }` for it, `time` being its last change, and stop successfully. Events that arrive during the check SHALL be handled in order afterwards.

#### Scenario: Line for the current state
- **GIVEN** `cover.garage` has been `open` since `2026-01-01T08:00:00Z`
- **WHEN** the user runs `hactl watch --entity cover.garage --until open`
- **THEN** it prints `{ "time": "2026-01-01T08:00:00Z", "id": "cover.garage", "state": "open", "context": "..." }` and exits with code 0

### Requirement: State bounds use redacted values
Both the initial state check and subsequent state-change events SHALL compare `--until <state>` exactly against the state as printed after redaction, matching `get entities --state`.

#### Scenario: Initial redacted state matches
- **GIVEN** `input_text.alarm` is a password helper with a nonempty state that prints as `REDACTED`
- **WHEN** the user runs `hactl watch --entity input_text.alarm --until REDACTED --timeout 10s`
- **THEN** the initial check prints `state: "REDACTED"` and exits with code 0 without waiting for an event

#### Scenario: Streamed state matches after redaction
- **GIVEN** `input_text.alarm` is an empty password helper
- **WHEN** it acquires a nonempty state during `hactl watch --entity input_text.alarm --until REDACTED --timeout 10s`
- **THEN** the command prints the event with `state: "REDACTED"` and exits with code 0

### Requirement: Connection loss and closed pipe
While watching, `hactl watch` SHALL keep the WebSocket alive (detecting a silent drop within 60 seconds), exit 0 cleanly if the reader closes standard output, and fail with `unreachable` if HA drops the connection (keeping any lines already printed on standard output). It SHALL NOT reconnect.

#### Scenario: Closed pipe
- **WHEN** the reader of standard output closes the pipe
- **THEN** `hactl watch` exits with code 0 without printing an error

### Requirement: Self-describing help
`hactl watch --help` SHALL describe NDJSON, every flag, and read-only behavior. It SHALL explain that `--until` takes a state, not a time, compares the printed (redacted) state both initially and for events, and stops at the first of `--count` or `--until` when both are set. It SHALL explain unbounded runs and how to follow event `context` IDs with `hactl logbook --context` and `hactl traces --context`. It SHALL say that event types outside HA's allowlist need an admin token.

#### Scenario: Help
- **WHEN** the user runs `hactl watch --help`
- **THEN** it documents NDJSON, read-only behavior, `--event`, `--timeout`, and that the first of the count and state conditions reached ends the stream
