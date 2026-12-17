## MODIFIED Requirements

### Requirement: Stopping conditions
`hactl watch` SHALL stop with code 0 after `--count <n>` lines or when a covered entity reaches `--until <state>`; it subscribes first, then prints `{ time, id, state, context }` for an entity already in that state. [CLI timeout](../cli/spec.md#requirement-timeout-durations) `--timeout` SHALL end it with code 0, or `timeout` when `--until` is unmet. `--until` without a state filter or with `--event`, and invalid values, SHALL fail with `usage_error` before connecting.

#### Scenario: Wait until state reached
- **GIVEN** `cover.garage` is `opening` and becomes `open` after 3 seconds
- **WHEN** running `hactl watch --entity cover.garage --until open --timeout 10s`
- **THEN** it prints the `open` state line and exits with code 0

#### Scenario: Already in target state
- **GIVEN** `cover.garage` is already `open`
- **WHEN** running `hactl watch --entity cover.garage --until open`
- **THEN** it prints one line with `id: "cover.garage"` and `state: "open"` and exits with code 0

#### Scenario: Condition timed out
- **GIVEN** `cover.garage` stays `closed`
- **WHEN** running `hactl watch --entity cover.garage --until open --timeout 5s`
- **THEN** it fails with `timeout`
