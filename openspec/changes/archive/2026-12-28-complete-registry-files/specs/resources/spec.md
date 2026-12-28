# Spec Delta

## ADDED Requirements

### Requirement: Disabled and hidden states
`get` SHALL print `disabled` and `hidden` of entities and devices with the values of their [documents](../apply/spec.md#requirement-disabled-and-hidden-values), left out when not set, like any other field. When an item is off only because of its owner, `disabled` SHALL be `device` or `config_entry`. Help SHALL say that a document has `false` for these, because it describes the item's own setting.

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

### Requirement: Registry items
`hactl get device` SHALL print `id`, `integrations`, `name`, `area`, `manufacturer`, `model`, `via` and `entryType`, one device adding `labels` and `disabled`, and accept `--area`. Areas SHALL have `id`, `name` and `floor`, floors `id`, `name` and `level`, labels `id`, `name` and `description`; one item adds `labels`, `temperatureEntity` and `humidityEntity` (areas), `aliases`, `icon` and `color` (labels) where HA has them.

#### Scenario: Device behind a bridge
- **GIVEN** a lamp is connected through a bridge device `b1`
- **WHEN** running `hactl get device`
- **THEN** the lamp's summary has `via: "b1"`

#### Scenario: Single label
- **GIVEN** label `night` with color `blue`
- **WHEN** running `hactl get label night`
- **THEN** it prints `night` with `name` and `color`
