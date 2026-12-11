## MODIFIED Requirements

### Requirement: Arbitrary HA events
With `--event <type>`, `hactl watch` SHALL subscribe to that HA event type and print one JSON line `{ time, event, data, context, parentContext }` per event. HA lets only admin tokens subscribe to event types outside its allowlist, which includes `state_changed`.

#### Scenario: Custom event stream
- **WHEN** the user runs `hactl watch --event automation_triggered --count 1` and an automation fires
- **THEN** it prints one JSON line with `event: "automation_triggered"` and `data`, then exits with code 0

#### Scenario: Event type needs admin
- **GIVEN** the token belongs to a non-admin user
- **WHEN** the user runs `hactl watch --event automation_triggered` and HA refuses the subscription
- **THEN** it fails with `ha_error` saying the event type needs an admin token, before printing any line

## ADDED Requirements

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

## REMOVED Requirements

### Requirement: Bounded waiting (`--count`, `--timeout`, `--until`)
**Reason**: Merged into "Stopping conditions".
**Migration**: None.

### Requirement: Already in the target state
**Reason**: Merged into "Stopping conditions".
**Migration**: None.

### Requirement: State bounds use redacted values
**Reason**: States are no longer redacted, so `--until` compares against HA's actual state like any other filter.
**Migration**: Pass the real state value to `--until`.
