# Spec Delta

## ADDED Requirements

### Requirement: Entity state and text filters
`hactl get entities` SHALL accept `--state <state>` (exact match against the entity's current state, e.g. `unavailable` or `on`) and `--search <text>` (case-insensitive substring match against entity `id`, `name`, `area` and `integration`). Both SHALL combine with existing filters.

#### Scenario: Unavailable entities
- **GIVEN** `sensor.patio_temp` has state `unavailable` and `sensor.kitchen_temp` has state `21`
- **WHEN** the user runs `hactl get entities --state unavailable`
- **THEN** it prints only `sensor.patio_temp`

#### Scenario: Substring filter
- **WHEN** the user runs `hactl get entities --search kitchen`
- **THEN** it prints only entities matching `kitchen` in id, name, area or integration

### Requirement: Bounded lists and counts
`hactl get entities`, `devices`, `areas`, `floors` and `labels` SHALL accept `--limit <n>` (whole number >= 1, truncating the sorted result array to the first `n` items) and `--count` (printing `{ "count": <n> }` instead of the array). Combining `--limit` or `--count` with a positional `<id>`, or passing a non-positive `--limit`, SHALL fail with `usage_error` without opening a connection.

#### Scenario: Count only
- **GIVEN** 12 lights exist
- **WHEN** the user runs `hactl get entities --domain light --count`
- **THEN** it prints `{ "count": 12 }`

#### Scenario: Limit with id
- **WHEN** the user runs `hactl get entities light.kitchen --limit 5`
- **THEN** it fails with `usage_error` and opens no connection
