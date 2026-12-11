# resources Specification

## Purpose

Lets a person or script read what a Home Assistant instance contains (its entities,
devices, areas, floors, labels, services, integrations, repairs, automations, scripts,
scenes, exposed entities and blueprints) as JSON that refers to related resources by ID.

## Requirements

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
Without an ID, a `get` command SHALL print a JSON array of the resource's summary objects,
sorted by `id`, unless `--count` is used. Automations, scripts and scenes sort by `entity`
instead, as a summary may have no config `id`. With an ID, it SHALL print one object with the
full detail, or fail with `not_found` if no item matches the ID and filters. Absent fields
SHALL be left out, never `null`.

#### Scenario: List
- **GIVEN** areas `living` and `kitchen`
- **WHEN** the user runs `hactl get areas`
- **THEN** it prints an array with `kitchen` first, then `living`

#### Scenario: Unknown ID
- **WHEN** the user runs `hactl get entities light.nope`
- **THEN** it fails with `not_found` naming the entity, and standard output is empty

### Requirement: References by ID
Resources SHALL refer to related resources by their IDs: an entity's `area`, `device` and `labels`, a device's `area`, `labels` and `via`, and an area's `floor` and `labels`.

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
An entity summary SHALL have `id` and, when available, `name`, `state`, `area`, `areaFrom`, `device`, and `integration`. A single entity SHALL add `labels`, `attributes`, `lastChanged`, and `hidden: true` when set. Both forms SHALL include `disabled: true` only when disabled in the registry. `name` SHALL prefer registry name, then original name, then the device's name for its main entity, then string `friendly_name`, else be omitted.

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

### Requirement: Which entities are listed
`hactl get entities` SHALL list every entity that has a state, including hidden ones. With `--all`, it SHALL also list every entity found only in the registry. Registry-only entries have no `state`, and are not necessarily disabled.

#### Scenario: Registry-only entity hidden by default
- **GIVEN** `sensor.unused` is registered but has no state
- **WHEN** the user runs `hactl get entities`
- **THEN** `sensor.unused` is not listed

#### Scenario: All entities
- **GIVEN** `sensor.unused` is disabled and has no state
- **WHEN** the user runs `hactl get entities --all`
- **THEN** `sensor.unused` is listed with `disabled: true` and no `state`

#### Scenario: Enabled entity with no state
- **GIVEN** `sensor.pending` is registered and has no state or disabled marker
- **WHEN** the user runs `hactl get entities --all`
- **THEN** `sensor.pending` is listed without `disabled` or `state`

#### Scenario: Single disabled entity
- **GIVEN** `sensor.unused` is disabled
- **WHEN** the user runs `hactl get entities sensor.unused`
- **THEN** it prints `sensor.unused` with `disabled: true`

### Requirement: Entity filters
`hactl get entities` SHALL accept `--domain`, `--area`, `--device`, `--floor` and `--label`,
each keeping only entities that match; combined filters SHALL all apply. An `--area`,
`--device`, `--floor` or `--label` ID that is not registered SHALL fail with `not_found`.
Valid filters that match no entities SHALL print an empty list or `{ "count": 0 }` with
`--count`, or fail with `not_found` for a positional ID.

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

#### Scenario: Floor through the area
- **GIVEN** `light.kitchen` gets area `kitchen` from its device, and `kitchen` is on floor `ground`
- **WHEN** the user runs `hactl get entities --floor ground`
- **THEN** `light.kitchen` is listed

#### Scenario: Own labels only
- **GIVEN** the device of `light.hall` has label `night`, and `light.hall` itself does not
- **WHEN** the user runs `hactl get entities --label night`
- **THEN** `light.hall` is not listed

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

### Requirement: Floor fields
`hactl get floors` SHALL list floors with `id`, `name`, and `level` when set. A single floor SHALL add `aliases` and `icon` when set.

#### Scenario: List
- **GIVEN** floor `ground` with level 0
- **WHEN** the user runs `hactl get floors`
- **THEN** it prints `{ "id": "ground", "name": "Ground", "level": 0 }` in an array

#### Scenario: Unknown floor
- **WHEN** the user runs `hactl get floors nope`
- **THEN** it fails with `not_found` naming `nope`

### Requirement: Label fields
`hactl get labels` SHALL list labels with `id`, `name`, and `description` when set. A single label SHALL add `color` and `icon` when set.

#### Scenario: Single label
- **GIVEN** label `night` with color `blue`
- **WHEN** the user runs `hactl get labels night`
- **THEN** it prints `night` with `name` and `color`

#### Scenario: No labels
- **GIVEN** the instance has no labels
- **WHEN** the user runs `hactl get labels`
- **THEN** it prints an empty array

### Requirement: Errors
Failures SHALL follow the shared error shape. A positional ID with no match or an unknown
reference for a filter that validates IDs against a registry SHALL fail with `not_found`.
Other filters that match nothing SHALL return an empty list or `{ "count": 0 }` with
`--count` when no positional ID is given.

#### Scenario: Error shape
- **WHEN** any `get` command fails
- **THEN** standard error starts with the code, and standard output is empty

#### Scenario: Unmatched domain filter
- **GIVEN** no services belong to the domain `nonexistent`
- **WHEN** the user runs `hactl get services --domain nonexistent`
- **THEN** it prints an empty array and exits successfully

### Requirement: Entity state and text filters
`hactl get entities` SHALL accept `--state <state>` (exact match against the entity's current state, e.g. `unavailable` or `on`) and `--search <text>` (case-insensitive substring match against entity `id`, `name`, `area` and `integration`). Both SHALL combine with the other filters.

#### Scenario: Unavailable entities
- **GIVEN** `sensor.patio_temp` has state `unavailable` and `sensor.kitchen_temp` has state `21`
- **WHEN** the user runs `hactl get entities --state unavailable`
- **THEN** it prints only `sensor.patio_temp`

#### Scenario: Substring filter
- **WHEN** the user runs `hactl get entities --search kitchen`
- **THEN** it prints only entities matching `kitchen` in ID, name, area ID or integration

### Requirement: Bounded lists and counts
Every `hactl get` list command SHALL accept `--limit <n>` (keeping the first `n` sorted
matches) and `--count` (printing `{ "count": <n> }` for the total matching items).
Combining both flags, or combining either with a positional ID, SHALL fail with
`usage_error` before connecting.

#### Scenario: Count only
- **GIVEN** 12 lights exist
- **WHEN** the user runs `hactl get entities --domain light --count`
- **THEN** it prints `{ "count": 12 }`

#### Scenario: Limit with count
- **WHEN** the user runs `hactl get entities --limit 5 --count`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: Limit with ID
- **WHEN** the user runs `hactl get entities light.kitchen --limit 5`
- **THEN** it fails with `usage_error` and opens no connection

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

### Requirement: Read automations, scripts and scenes
`hactl get automations|scripts|scenes [id]` SHALL list `{ id, entity, name, state, lastTriggered, hash }` summaries sorted by `entity`, omitting absent fields; YAML-defined items have no `hash`. For an editor config ID it SHALL print that summary plus `config`, exactly the body `hactl apply` accepts, or fail with `not_found`. Help SHALL say that `related` and `traces` take the `entity` value.

#### Scenario: Inspect one automation
- **GIVEN** automation `evening_lights` exists with entity `automation.evening_lights`
- **WHEN** the user runs `hactl get automations evening_lights`
- **THEN** it prints its `id`, `entity`, `name`, `state`, `lastTriggered`, `hash` and `config`

#### Scenario: YAML-defined automation in the list
- **GIVEN** automation `automation.hall_motion` is defined in YAML with ID `hall_motion`
- **WHEN** the user runs `hactl get automations`
- **THEN** its summary has `id` and `entity` but no `hash`

### Requirement: Read dashboards
`hactl get dashboards` SHALL list named dashboards as `{ id, title, mode }` sorted by `id` (the URL path). `hactl get dashboards <url-path>` SHALL print `{ id, mode, hash, title, icon, sidebar, requireAdmin, config }`, where everything after `hash` is exactly the file `hactl apply dashboard` accepts, `config` omitted when no body is saved. An unlisted path SHALL fail with `not_found`; in recovery mode body reads SHALL fail with `ha_error`.

#### Scenario: Dashboard without a body
- **GIVEN** storage dashboard `wall-tablet` has no saved body
- **WHEN** the user runs `hactl get dashboards wall-tablet`
- **THEN** it prints its metadata and `hash` without `config`

### Requirement: Read helpers
`hactl get helpers` SHALL list helpers of the domains `hactl apply helper` supports as `{ id, entity, name, hash }` sorted by `id` (`<domain>.<id>`); YAML-defined helpers have no `hash`. `hactl get helpers <domain>.<id>` SHALL print `{ id, entity, hash, config }` for a UI-created helper, `config` being exactly the file `apply` accepts, and fail with `not_found` otherwise.

#### Scenario: One helper
- **WHEN** the user runs `hactl get helpers input_boolean.guest_mode`
- **THEN** it prints its `id`, `entity`, `hash` and `config`

### Requirement: Read custom components
`hactl get components` SHALL list the domains under `custom_components` on the instance, and `hactl get components <domain>` SHALL print `{ id, hash, files }` with `files` the sorted `{ path, sha256 }` manifest, ignoring `__pycache__` folders and `.pyc` files. Both SHALL use the active context's SSH route and fail with `ssh_not_configured` without one; an absent domain SHALL fail with `not_found`.

#### Scenario: Inspect a component
- **GIVEN** `custom_components/my_integration` holds `__init__.py` and `manifest.json`
- **WHEN** the user runs `hactl get components my_integration`
- **THEN** it prints both files with their digests and the manifest `hash`

#### Scenario: No SSH
- **GIVEN** the active context has no `ssh`
- **WHEN** the user runs `hactl get components`
- **THEN** it fails with `ssh_not_configured`
