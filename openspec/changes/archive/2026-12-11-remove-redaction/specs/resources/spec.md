## MODIFIED Requirements

### Requirement: Entity state and text filters
`hactl get entities` SHALL accept `--state <state>` (exact match against the entity's current state, e.g. `unavailable` or `on`) and `--search <text>` (case-insensitive substring match against entity `id`, `name`, `area` and `integration`). Both SHALL combine with the other filters.

#### Scenario: Unavailable entities
- **GIVEN** `sensor.patio_temp` has state `unavailable` and `sensor.kitchen_temp` has state `21`
- **WHEN** the user runs `hactl get entities --state unavailable`
- **THEN** it prints only `sensor.patio_temp`

#### Scenario: Substring filter
- **WHEN** the user runs `hactl get entities --search kitchen`
- **THEN** it prints only entities matching `kitchen` in ID, name, area ID or integration
