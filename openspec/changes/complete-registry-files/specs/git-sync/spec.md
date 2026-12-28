# Spec Delta

## MODIFIED Requirements

### Requirement: Push result
On success push SHALL print `{ operations, restartRequired }`: `operations` lists `{ kind, id, operation }` for every write in order, omitting no-ops, and `restartRequired` is `true` when a component or package changed or HA needs a restart to enable an item. Push SHALL NOT reload, check the configuration or restart HA.

#### Scenario: Component updated
- **WHEN** a push updates a custom component
- **THEN** the result has `restartRequired: true` and HA is not restarted

## ADDED Requirements

### Requirement: Complete registry files
Every area, floor, label, entity and device file that pull writes SHALL contain all managed fields in a fixed order, with `null` for an unset value and `[]` for an empty list. Unset values SHALL mean the same as leaving the field out and SHALL NOT change the lock hash. A file that matches HA SHALL NOT be rewritten only to add them.

#### Scenario: Entity without changes
- **WHEN** pulling an enabled entity that nobody changed
- **THEN** the file has `name: null`, `icon: null`, `area: null`, `labels: []`, `aliases: []`, `hidden: false` and `disabled: false`

#### Scenario: Existing short file
- **GIVEN** a locked file from before this change that matches HA and holds only `labels: []`
- **WHEN** running `hactl sync pull`
- **THEN** the file is unchanged and status stays `clean`

### Requirement: Settings that were not managed before
A locked item whose file and lock come from a hactl version that did not manage one of its settings SHALL be treated as changed in HA when that setting has a value. Status SHALL report `remote_modified`, pull SHALL add the value, and push SHALL refuse it with `conflict` instead of clearing it. The lock version SHALL stay 1.

#### Scenario: First use after an upgrade
- **GIVEN** a clean workspace from an earlier version, and one area with a temperature sensor
- **WHEN** running `hactl sync push` and then `hactl sync pull`
- **THEN** push fails with `conflict` without writing, and pull adds the sensor to that file only

### Requirement: Flags in registry files
Pull SHALL write `disabled` and `hidden` as `false` when HA has no restriction, `true` when a user set it and `null` for any other source. When the file being replaced or moved has an explicit `false` and HA has another source than a user, pull SHALL keep `false`, also with `--force`. A difference between `false`, `null` and a missing flag alone SHALL NOT count as a local edit.

#### Scenario: Disabled by the integration
- **WHEN** pulling an entity for the first time that its integration disabled
- **THEN** the file has `disabled: null`

#### Scenario: Enabled in Home Assistant
- **GIVEN** a user enabled an entity in HA that its integration disables by default
- **WHEN** pulling it for the first time
- **THEN** the file has `disabled: false`

#### Scenario: Pending change survives a pull
- **GIVEN** a locked file was edited to `disabled: false` for an entity its integration disabled, and its area changed in HA
- **WHEN** running `hactl sync pull`
- **THEN** the file has the new area and still has `disabled: false`

### Requirement: Restore enabled items
When a file has an explicit `false` flag and the integration's restriction applies in HA, push SHALL lift it. This difference alone SHALL NOT be a conflict for a locked item. Status SHALL report `local_modified` instead of `clean` or `converged`, and `takeover` instead of `untracked_match` for an unlocked file.

#### Scenario: Default applies again
- **GIVEN** a clean entity file with `disabled: false`, and HA registered the entity again as disabled by its integration
- **WHEN** running `hactl sync status` and `hactl sync push`
- **THEN** status reports `local_modified` and push enables the entity

#### Scenario: Restriction from the config entry
- **GIVEN** the same file, and the entity's config entry is disabled
- **WHEN** running `hactl sync push`
- **THEN** the item is not written and does not block other changes

### Requirement: Flag help
Entity and device help for apply and pull SHALL explain `true`, `false` and `null`, that a missing flag means `null`, and that hactl cannot return an item to its integration's default once it is enabled.

#### Scenario: Read a pulled file
- **WHEN** reading `hactl sync pull entity --help`
- **THEN** it explains which value means enabled, disabled by a user and disabled by something else
