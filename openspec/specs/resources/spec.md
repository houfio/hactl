# resources Specification

## Purpose

Lets a person or script read what a Home Assistant instance contains (its entities, devices and areas) as JSON that refers to related resources by id.

## Requirements

### Requirement: get without a resource shows help
`hactl get` on its own SHALL print the help for the `get` commands and change nothing.

#### Scenario: Help
- **WHEN** the user runs `hactl get`
- **THEN** it prints the help listing `entities`, `devices`, `areas` and `services`, and exits with code 0

### Requirement: Read from the active context
`hactl get` commands SHALL read from the active context, failing with the context and connection errors before printing anything. They SHALL NOT use SSH, so they work on contexts without `ssh`.

#### Scenario: Context without SSH
- **GIVEN** the active context has no `ssh`
- **WHEN** the user runs `hactl get areas`
- **THEN** it succeeds without any SSH call

#### Scenario: Missing token
- **GIVEN** the active context has no token
- **WHEN** the user runs `hactl get entities`
- **THEN** it fails with `token_missing` and makes no request

### Requirement: Lists and single items
Without an id, a `get` command SHALL print a JSON array of the resource's summary objects, sorted by `id`. With an id, it SHALL print one object with the full detail. Absent fields SHALL be left out, never `null`.

#### Scenario: List
- **GIVEN** areas `living` and `kitchen`
- **WHEN** the user runs `hactl get areas`
- **THEN** it prints an array with `kitchen` first, then `living`

#### Scenario: Unknown id
- **WHEN** the user runs `hactl get entities light.nope`
- **THEN** it fails with `not_found` naming the entity, and standard output is empty

### Requirement: References by id
Resources SHALL refer to related resources by their ids: an entity's `area` and `device`, and a device's `area`.

#### Scenario: Entity on a device
- **GIVEN** entity `light.kitchen` belongs to device `8f3c` in area `kitchen`
- **WHEN** the user runs `hactl get entities light.kitchen`
- **THEN** it has `device` `8f3c` and `area` `kitchen`

### Requirement: Area of an entity
An entity's `area` SHALL be its own area when set, otherwise its device's area. `areaFrom` SHALL be `entity` or `device` accordingly, and left out when there is no area.

#### Scenario: Area from the device
- **GIVEN** entity `light.kitchen` has no area, and its device is in `kitchen`
- **WHEN** the user runs `hactl get entities light.kitchen`
- **THEN** its `area` is `kitchen`, and `areaFrom` is `device`

#### Scenario: Own area wins
- **GIVEN** entity `sensor.hall_temp` is in `hall`, and its device is in `kitchen`
- **WHEN** the user runs `hactl get entities sensor.hall_temp`
- **THEN** its `area` is `hall`, and `areaFrom` is `entity`

### Requirement: Entity fields
An entity summary SHALL have `id`, `name`, and `state` when it has one, plus `area`, `areaFrom`, `device` and `integration` when set. A single entity SHALL add `labels`, `attributes`, `lastChanged`, and `hidden: true` or `disabled: true` when set. The name SHALL be the entity's own short name, without its device or area: the registry name, otherwise the original name, otherwise the device's name for a device's main entity, otherwise the `friendly_name` attribute.

#### Scenario: Short name
- **GIVEN** `binary_sensor.dimmer_battery` has original name `Battery` and `friendly_name` `Hue dimmer switch 1 Battery`
- **WHEN** the user runs `hactl get entities binary_sensor.dimmer_battery`
- **THEN** its `name` is `Battery`, and its `device` identifies the dimmer

#### Scenario: Main entity of a device
- **GIVEN** `switch.desk_plug` has no name or original name of its own, and its device is named `Desk plug`
- **WHEN** the user runs `hactl get entities switch.desk_plug`
- **THEN** its `name` is `Desk plug`

#### Scenario: Entity without a registry entry
- **GIVEN** `sensor.yaml_only` has a state but no registry entry
- **WHEN** the user runs `hactl get entities sensor.yaml_only`
- **THEN** it has `id`, `name` from `friendly_name`, `state`, `attributes` and `lastChanged`, and no `area`, `device` or `integration`

### Requirement: Credentials are redacted
An entity's `attributes` SHALL have credentials replaced by `REDACTED`: values under keys naming a token, password, secret, passcode, pairing or discriminator, and `token` or `authSig` parameters in URLs.

#### Scenario: Camera
- **WHEN** the user runs `hactl get entities camera.door`
- **THEN** `access_token` is `REDACTED`, as is the `token` parameter of `entity_picture`

### Requirement: Which entities are listed
`hactl get entities` SHALL list every entity that has a state, including hidden ones. With `--all`, it SHALL also list disabled entities, which have `disabled: true` and no `state`.

#### Scenario: Disabled entity hidden by default
- **GIVEN** `sensor.unused` is disabled
- **WHEN** the user runs `hactl get entities`
- **THEN** `sensor.unused` is not listed

#### Scenario: All entities
- **GIVEN** `sensor.unused` is disabled
- **WHEN** the user runs `hactl get entities --all`
- **THEN** `sensor.unused` is listed with `disabled: true` and no `state`

#### Scenario: Single disabled entity
- **GIVEN** `sensor.unused` is disabled
- **WHEN** the user runs `hactl get entities sensor.unused`
- **THEN** it prints `sensor.unused` with `disabled: true`

### Requirement: Entity filters
`hactl get entities` SHALL accept `--domain`, `--area` and `--device`, each keeping only entities that match; combined filters SHALL all apply. An `--area` or `--device` id that is not registered SHALL fail with `not_found`. Filters that match nothing, including any domain no entity has, SHALL print an empty array.

#### Scenario: Lights in the kitchen
- **WHEN** the user runs `hactl get entities --domain light --area kitchen`
- **THEN** it prints only `light.*` entities whose area is `kitchen`

#### Scenario: Unknown filter value
- **WHEN** the user runs `hactl get entities --area foo`
- **THEN** it fails with `not_found` naming the area, and standard output is empty

#### Scenario: Nothing matches
- **GIVEN** there are lights, but none in area `hall`
- **WHEN** the user runs `hactl get entities --domain light --area hall`
- **THEN** it prints an empty array

### Requirement: Device fields
A device summary SHALL have `id`, `name`, `integrations`, and `area`, `manufacturer` and `model` when set. A single device SHALL add `disabled: true` when set. The name SHALL be the user's name for it, otherwise its own name. `hactl get devices` SHALL accept `--area`, failing with `not_found` for an area that does not exist.

#### Scenario: Devices in an area
- **WHEN** the user runs `hactl get devices --area kitchen`
- **THEN** it prints only devices whose area is `kitchen`

### Requirement: Area fields
An area SHALL have `id`, `name`, and `floor` when set; a single area SHALL be the same object.

#### Scenario: Single area
- **WHEN** the user runs `hactl get areas kitchen`
- **THEN** it prints `{ "id": "kitchen", "name": "Kitchen" }` plus `floor` when set

### Requirement: Errors
Failures SHALL follow the shared error shape, with codes from the context and connection errors plus `not_found` for an id or filter value that does not exist.

#### Scenario: Error shape
- **WHEN** any `get` command fails
- **THEN** standard error starts with the code, and standard output is empty
