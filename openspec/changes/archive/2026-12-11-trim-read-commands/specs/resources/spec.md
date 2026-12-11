## ADDED Requirements

### Requirement: Get lists and items
`hactl get <kind>` SHALL read the active context, without SSH except for components, and print a JSON array of summaries sorted by ID unless the kind says otherwise; `hactl get <kind> <id>` SHALL print one object with the full detail, or fail with `not_found`. Items SHALL refer to related items by ID, and absent fields SHALL be left out, never `null`. Context and connection errors SHALL occur before anything is printed.

#### Scenario: List
- **GIVEN** areas `living` and `kitchen`
- **WHEN** the user runs `hactl get areas`
- **THEN** it prints an array with `kitchen` first, then `living`

#### Scenario: Unknown ID
- **WHEN** the user runs `hactl get entities light.nope`
- **THEN** it fails with `not_found` naming the entity, and standard output is empty

### Requirement: Entities
An entity summary SHALL have `id`, `name`, `state`, `area`, `areaFrom`, `device`, `integration` and `disabled` when available; one entity adds `labels`, `attributes`, `lastChanged`, `hidden`, `aliases`, `icon` and `entityCategory`. `area` SHALL be the entity's own area, else its device's, with `areaFrom` saying which. The list SHALL hold every entity with a state, and with `--all` also registry-only entities, which have no `state`.

#### Scenario: Area from the device
- **GIVEN** entity `light.kitchen` has no area, and its device is in `kitchen`
- **WHEN** the user runs `hactl get entities light.kitchen`
- **THEN** its `area` is `kitchen`, and `areaFrom` is `device`

#### Scenario: All entities
- **GIVEN** `sensor.unused` is disabled and has no state
- **WHEN** the user runs `hactl get entities --all`
- **THEN** `sensor.unused` is listed with `disabled: true` and no `state`

### Requirement: Filter entities
`hactl get entities` SHALL accept `--domain`, `--area`, `--device`, `--floor`, `--label`, `--state` (exact state) and `--search` (case-insensitive substring of ID, name, area or integration), all applying together; `--floor` matches through the entity's area and `--label` only its own labels. An unregistered area, device, floor or label SHALL fail with `not_found`; filters matching nothing print an empty list.

#### Scenario: Lights in the kitchen
- **WHEN** the user runs `hactl get entities --domain light --area kitchen`
- **THEN** it prints only `light.*` entities whose area is `kitchen`

#### Scenario: Unknown filter value
- **WHEN** the user runs `hactl get entities --area foo`
- **THEN** it fails with `not_found` naming the area

### Requirement: Registry items
`hactl get devices` SHALL print `id`, `integrations`, `name`, `area`, `manufacturer`, `model`, `via` and `entryType`, one device adding `labels` and `disabled`, and accept `--area`. Areas SHALL have `id`, `name` and `floor`, floors `id`, `name` and `level`, labels `id`, `name` and `description`; one item adds `labels` (areas), `aliases`, `icon` and `color` (labels) where HA has them.

#### Scenario: Device behind a bridge
- **GIVEN** a lamp is connected through a bridge device `b1`
- **WHEN** the user runs `hactl get devices`
- **THEN** the lamp's summary has `via: "b1"`

#### Scenario: Single label
- **GIVEN** label `night` with color `blue`
- **WHEN** the user runs `hactl get labels night`
- **THEN** it prints `night` with `name` and `color`

## REMOVED Requirements

### Requirement: Read from the active context
**Reason**: Merged into "Get lists and items".
**Migration**: None.

### Requirement: Lists and single items
**Reason**: Merged into "Get lists and items".
**Migration**: None.

### Requirement: References by ID
**Reason**: Merged into "Get lists and items".
**Migration**: None.

### Requirement: Errors
**Reason**: Merged into "Get lists and items" and "Filter entities".
**Migration**: None.

### Requirement: Area of an entity
**Reason**: Merged into "Entities".
**Migration**: None.

### Requirement: Entity fields
**Reason**: Merged into "Entities".
**Migration**: None.

### Requirement: Which entities are listed
**Reason**: Merged into "Entities".
**Migration**: None.

### Requirement: Entity registry details
**Reason**: Merged into "Entities".
**Migration**: None.

### Requirement: Entity filters
**Reason**: Merged into "Filter entities".
**Migration**: None.

### Requirement: Entity state and text filters
**Reason**: Merged into "Filter entities".
**Migration**: None.

### Requirement: Device fields
**Reason**: Merged into "Registry items".
**Migration**: None.

### Requirement: Area fields
**Reason**: Merged into "Registry items".
**Migration**: None.

### Requirement: Floor fields
**Reason**: Merged into "Registry items".
**Migration**: None.

### Requirement: Label fields
**Reason**: Merged into "Registry items".
**Migration**: None.

### Requirement: Exposed entity fields
**Reason**: Rarely needed read-only view; not required to control the instance.
**Migration**: None.

### Requirement: Blueprint fields
**Reason**: Automations and scripts using a blueprint are applied like any other config; listing blueprint files adds little.
**Migration**: None.
