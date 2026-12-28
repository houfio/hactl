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
- **WHEN** exporting and updating unrelated metadata on an entity hidden or disabled by HA rather than a user
- **THEN** omit those reasons from user settings, send no reset for them and reject `true` for such a flag with `conflict`

## ADDED Requirements

### Requirement: Lift an integration's restriction
For `entity` and `device`, an explicit `false` for `disabled` or `hidden` SHALL lift a restriction the integration set, while an omitted or null flag SHALL keep it. The preview SHALL report `update` with a `diff` entry giving the source as `live` and `false` as `local`. The write SHALL fail with `ha_error` if the restriction remains.

#### Scenario: Entity disabled by default
- **GIVEN** an integration added `sensor.load` disabled
- **WHEN** applying a document with `disabled: false`
- **THEN** the entity is enabled and applying it again is a `noop`

#### Scenario: Flag left out
- **GIVEN** the same entity
- **WHEN** applying a document with only a name
- **THEN** set the name and leave the entity disabled

### Requirement: Restrictions from a device or config entry
When an item is disabled because its device or config entry is, an explicit `disabled: false` SHALL NOT change it or fail, because HA enables the item together with its owner. The result and preview SHALL add `disabledBy` with that source.

#### Scenario: Integration is disabled
- **GIVEN** a config entry is disabled, and with it all of its entities
- **WHEN** applying `disabled: false` to one of them
- **THEN** report `noop` with `disabledBy: "config_entry"`

### Requirement: Restart after enabling
When HA says that enabling an item needs a restart, the apply result SHALL have `restartRequired: true`. Help SHALL say that HA otherwise reloads the integration about 30 seconds later, that the entity has no state before that, and that the reload briefly affects the integration's other entities.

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
