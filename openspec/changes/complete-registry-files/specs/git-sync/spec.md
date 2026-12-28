# Spec Delta

## ADDED Requirements

### Requirement: Complete registry files
Every area, floor, label, entity and device file that pull writes SHALL contain all managed fields in a fixed order, with `null` for an unset value, `[]` for an empty list and `false` for a flag that is off. Defaults SHALL mean the same as leaving the field out and SHALL NOT change the lock hash. A file that matches HA SHALL NOT be rewritten only to add them.

#### Scenario: Entity without changes
- **WHEN** pulling an enabled entity that nobody changed
- **THEN** the file has `name: null`, `icon: null`, `area: null`, `labels: []`, `aliases: []`, `hidden: false` and `disabled: false`

#### Scenario: Entity disabled by its integration
- **WHEN** pulling it
- **THEN** the file has `disabled: integration`, and pushing it back writes nothing

#### Scenario: Existing short file
- **GIVEN** a locked file from an earlier version that matches HA and holds only `labels: []`
- **WHEN** running `hactl sync pull`
- **THEN** the file is unchanged and status reports no change

### Requirement: Settings that were not managed before
A locked item whose file and lock come from a hactl version that did not manage one of its settings SHALL be treated as changed in HA when that setting is not at its default. Status SHALL report `remote: "modified"`, pull SHALL add the value, and push SHALL skip it, or refuse it when the file changed too, instead of resetting it. The lock version SHALL stay 1.

#### Scenario: First use after an upgrade
- **GIVEN** a clean workspace from an earlier version, with an entity its integration disabled and an area with a temperature sensor
- **WHEN** running `hactl sync push` and then `hactl sync pull`
- **THEN** push skips those two items, and pull changes only their files

### Requirement: Flag help
Entity and device help for apply and pull SHALL explain the values of `disabled` and `hidden`, that leaving one out enables or shows the item, and that hactl cannot return it to the integration's choice.

#### Scenario: Read a pulled file
- **WHEN** reading `hactl sync pull entity --help`
- **THEN** it explains which value means enabled, disabled by a user and disabled by the integration
