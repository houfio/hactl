# Spec Delta

## MODIFIED Requirements

### Requirement: References by ID
Resources SHALL refer to related resources by their IDs: an entity's `area`, `device` and `labels`, a device's `area`, `labels` and `via`, and an area's `floor` and `labels`.

#### Scenario: Entity on a device
- **GIVEN** entity `light.kitchen` belongs to device `8f3c` in area `kitchen`
- **WHEN** the user runs `hactl get entities light.kitchen`
- **THEN** it has `device` `8f3c` and `area` `kitchen`

### Requirement: Device fields
A device summary SHALL have `id` and `integrations`, plus `name`, `area`, `manufacturer`, `model`, `via` (the parent device's ID) and `entryType` when available. A single device SHALL add `labels`, and `disabled: true` when set. The name SHALL be the user's name for it, otherwise its own name, or omitted if neither is available. `hactl get devices` SHALL accept `--area`, failing with `not_found` for an area that does not exist.

#### Scenario: Devices in an area
- **WHEN** the user runs `hactl get devices --area kitchen`
- **THEN** it prints only devices whose area is `kitchen`

#### Scenario: Service device
- **WHEN** HA registers an app as a service device
- **THEN** its summary has `entryType: "service"`

#### Scenario: Device behind a bridge
- **GIVEN** a lamp is connected through a bridge device `b1`
- **WHEN** the user runs `hactl get devices`
- **THEN** the lamp's summary has `via: "b1"`

### Requirement: Area fields
An area SHALL have `id`, `name`, and `floor` when set. A single area SHALL add `labels`, and `aliases` and `icon` when set.

#### Scenario: Single area
- **WHEN** the user runs `hactl get areas kitchen`
- **THEN** it prints `{ "id": "kitchen", "name": "Kitchen" }` plus `labels`, and `floor`, `aliases` and `icon` when set

## ADDED Requirements

### Requirement: Entity registry details
A single entity SHALL also include `aliases`, and `icon` (the registry override) and `entityCategory` when set.

#### Scenario: Diagnostic entity
- **GIVEN** `sensor.plug_signal` has entity category `diagnostic` and icon `mdi:wifi`
- **WHEN** the user runs `hactl get entities sensor.plug_signal`
- **THEN** it has `entityCategory: "diagnostic"`, `icon: "mdi:wifi"` and `aliases`

### Requirement: Exposed entity fields
`hactl get exposed-entities` SHALL list entities exposed to at least one voice assistant as `{ id, assistants }`, with `assistants` the sorted assistant names HA uses, such as `conversation`, `cloud.alexa` and `cloud.google_assistant`.

#### Scenario: Entity exposed to two assistants
- **GIVEN** `light.kitchen` is exposed to `conversation` and `cloud.google_assistant`
- **WHEN** the user runs `hactl get exposed-entities`
- **THEN** its entry lists both assistants

### Requirement: Blueprint fields
`hactl get blueprints` SHALL list the blueprints of the `automation`, `script` and `template` domains as `{ id, name, domain }` sorted by `id` (`<domain>/<path>`), adding `error` for a blueprint HA cannot load. A single blueprint SHALL add its `description`, `inputs`, `sourceUrl` and `author` when set. `--domain` SHALL limit the list to one domain.

#### Scenario: Inputs of a blueprint
- **WHEN** the user runs `hactl get blueprints automation/motion_light.yaml`
- **THEN** it prints the blueprint's name and its inputs with their names, descriptions, selectors and defaults

#### Scenario: Blueprint HA cannot load
- **WHEN** a blueprint file holds invalid YAML
- **THEN** its list entry has `id` and `error` with HA's message
