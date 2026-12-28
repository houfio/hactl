# Spec Delta

## MODIFIED Requirements

### Requirement: Entity and device metadata
`entity` and `device` SHALL replace only writable metadata: `name`, `area`, `labels`, `disabled`, plus `icon`, `aliases`, `hidden` for entities. Omitted or null fields clear user overrides and set lists to `[]`. Neither kind can be created. Standalone `entityId` explicitly renames an entity; omission keeps its ID. Preview SHALL warn that references are not updated.

#### Scenario: Move a light to another area
- **WHEN** applying `entity light.kitchen` with only `area: dining`
- **THEN** assign the new area, clear other writable overrides and retain the entity ID

#### Scenario: Unknown entity
- **WHEN** the user applies `entity light.nope`
- **THEN** it fails with `not_found`

#### Scenario: Clear device overrides
- **WHEN** applying `{}` to an existing device
- **THEN** clear the user's name, area, labels and disable override without modifying integration-provided details

#### Scenario: Integration-owned restriction
- **WHEN** exporting an entity that its integration disabled, changing only its name and applying the result
- **THEN** set the name, leave the entity disabled and send no reset for it

## ADDED Requirements

### Requirement: Disabled and hidden values
`disabled` and `hidden` SHALL be `false` for the default, `true` for a user's choice or `integration` for a restriction the integration set. Null and omission SHALL mean `false`, which lifts either restriction. `true` SHALL replace `integration`. `integration` SHALL be accepted only where it already applies and otherwise fail with `conflict`, because HA cannot restore it. Another value SHALL fail with `usage_error`.

#### Scenario: Enable an entity disabled by default
- **GIVEN** an integration added `sensor.load` disabled
- **WHEN** applying a document with `disabled: false`, or without `disabled`
- **THEN** the preview shows `disabled` changing from `integration`, the write enables the entity, and applying it again is a `noop`

#### Scenario: Back to the integration's choice
- **WHEN** applying `disabled: integration` to an enabled entity
- **THEN** it fails with `conflict` without writing

### Requirement: Restrictions from an owner
An item that is off only because its device or config entry is disabled SHALL count as `false`, because HA enables it together with its owner. Applying `false` SHALL be a `noop`. Help SHALL point to `disabled` in `get` for the reason an item is still off.

#### Scenario: Integration is disabled
- **GIVEN** a config entry is disabled, and with it all of its entities
- **WHEN** applying `disabled: false` to one of them
- **THEN** report `noop` and send nothing to HA

### Requirement: Restart after enabling
When HA says that enabling an item needs a restart, the apply result and the push row SHALL have `restartRequired: true`. Help SHALL say that HA otherwise reloads the integration about 30 seconds later, that the entity is unavailable before that, and that the reload briefly affects the integration's other entities.

#### Scenario: Integration that cannot reload
- **WHEN** enabling an entity whose integration cannot be reloaded
- **THEN** the result has `restartRequired: true` and hactl does not restart HA

### Requirement: Area sensors
`area` SHALL manage `temperatureEntity` and `humidityEntity` as entity references, and null or omission SHALL clear them. When HA refuses an entity that has no state or measures something else, apply SHALL fail with `ha_error` carrying HA's message. `--allow-unknown-refs` SHALL NOT bypass this.

#### Scenario: Set the temperature of a room
- **WHEN** applying an area with `temperatureEntity: sensor.kitchen_temp`
- **THEN** HA uses that sensor for the area, and removing it from the document clears it

#### Scenario: Wrong kind of sensor
- **WHEN** `temperatureEntity` names a humidity sensor
- **THEN** it fails with `ha_error` and leaves the area unchanged
