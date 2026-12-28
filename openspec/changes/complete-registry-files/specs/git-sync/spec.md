# Spec Delta

## MODIFIED Requirements

### Requirement: Push result
On success push SHALL print `{ operations, restartRequired }`: `operations` lists `{ kind, id, operation }` for every write in order, omitting no-ops, and `restartRequired` is `true` when a component or package changed or HA needs a restart to enable an item. Push SHALL NOT reload, check the configuration or restart HA.

#### Scenario: Component updated
- **WHEN** a push updates a custom component
- **THEN** the result has `restartRequired: true` and HA is not restarted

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
- **THEN** the file is unchanged and status stays `clean`

### Requirement: Settings that were not managed before
A locked item whose file and lock come from a hactl version that did not manage one of its settings SHALL be treated as changed in HA when that setting is not at its default. Status SHALL report `remote_modified`, pull SHALL add the value, and push SHALL refuse it with `conflict` instead of resetting it. The lock version SHALL stay 1.

#### Scenario: First use after an upgrade
- **GIVEN** a clean workspace from an earlier version, with an entity its integration disabled and an area with a temperature sensor
- **WHEN** running `hactl sync push` and then `hactl sync pull`
- **THEN** push fails with `conflict` without writing, and pull changes only the files of those two items

### Requirement: Flag help
Entity and device help for apply and pull SHALL explain the values of `disabled` and `hidden`, that leaving one out enables or shows the item, and that hactl cannot return it to the integration's choice.

#### Scenario: Read a pulled file
- **WHEN** reading `hactl sync pull entity --help`
- **THEN** it explains which value means enabled, disabled by a user and disabled by the integration
