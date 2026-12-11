## MODIFIED Requirements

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
- **THEN** it prints at most 5 state entries including attributes
