## MODIFIED Requirements

### Requirement: Filters
`--entity` and `--device` SHALL each be repeatable and limit the entries to those ids. HA matches `--device` only against entries it records with that device, such as device events, not against state changes of the device's entities. `--event-context <id>` SHALL limit them to entries of that HA event context, such as what one automation run caused; it is not a hactl profile. An `--entity` or `--device` that does not exist SHALL fail with `not_found` before the logbook is read.

#### Scenario: Several entities
- **WHEN** running `hactl logbook --entity light.hall --entity light.kitchen`
- **THEN** it prints only entries of those two entities

#### Scenario: One run
- **GIVEN** `hactl traces automation.hall_light last` printed `context` `01ABC`
- **WHEN** running `hactl logbook --event-context 01ABC`
- **THEN** it prints the entries of that run, such as the automation triggering and the light turning on

#### Scenario: Unknown entity
- **WHEN** running `hactl logbook --entity light.nope`
- **THEN** it fails with `not_found` naming `light.nope`, and the logbook is not read

#### Scenario: Entity without logbook entries
- **GIVEN** `sensor.outside_temperature` has a unit of measurement
- **WHEN** running `hactl logbook --entity sensor.outside_temperature`
- **THEN** it prints `[]`, as HA keeps such sensors out of the logbook
