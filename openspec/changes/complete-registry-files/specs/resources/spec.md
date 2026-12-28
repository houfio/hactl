# Spec Delta

## ADDED Requirements

### Requirement: Disabled and hidden states
`get` SHALL print `disabled` and `hidden` of entities and devices with the values of their [documents](../apply/spec.md#requirement-disabled-and-hidden-values), left out when `false`. When an item is off only because of its owner, `disabled` SHALL be `device` or `config_entry`. Help SHALL say that a document has `false` for these, because it describes the item's own setting.

#### Scenario: Find entities disabled by default
- **WHEN** running `hactl get entity --all`
- **THEN** an entity that its integration disabled has `disabled: "integration"`, and one that a user disabled has `disabled: true`

#### Scenario: Integration is off
- **GIVEN** an entity is off because its config entry is disabled
- **WHEN** running `hactl get entity <id>` with and without `--config`
- **THEN** the detail has `disabled: "config_entry"` and the document has `disabled: false`

### Requirement: Complete registry export
For areas, floors, labels, entities and devices, `get <kind> <id> --config` SHALL print the same complete document that a first pull writes, including unset fields. Applying it unchanged SHALL be a `noop`.

#### Scenario: Export an entity its integration disabled
- **WHEN** exporting it with `--config`
- **THEN** the document has `disabled: integration`, and applying it leaves the entity disabled

## MODIFIED Requirements

### Requirement: Entities
An entity summary SHALL have `id`, `name`, `state`, `area`, `areaFrom`, `device`, `integration` and `disabled` when available; one entity adds `configEntry` (owning entry ID when known), `labels`, `attributes`, `lastChanged`, `hidden`, `aliases`, `icon` and `entityCategory`. `area` SHALL be the entity's own area, else its device's, with `areaFrom` saying which. The list SHALL hold every entity with a state, and with `--all` also registry-only entities, which have no `state`.

#### Scenario: Area from the device
- **GIVEN** entity `light.kitchen` has no area, and its device is in `kitchen`
- **WHEN** running `hactl get entity light.kitchen`
- **THEN** its `area` is `kitchen`, and `areaFrom` is `device`

#### Scenario: All entities
- **GIVEN** a user disabled `sensor.unused`, so it has no state
- **WHEN** running `hactl get entity --all`
- **THEN** `sensor.unused` is listed with `disabled: true` and no `state`
