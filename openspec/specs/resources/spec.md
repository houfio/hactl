# resources Specification

## Purpose

Lets a person or script read what a Home Assistant instance contains (its entities,
devices, areas, floors, labels, services, integrations, repairs, automations, scripts,
scenes, helpers, dashboards and custom components) as JSON that refers to related
resources by ID.

## Requirements

### Requirement: Get lists and items
`hactl get <kind>` SHALL read the active context, without SSH except for components, and print a JSON array of summaries sorted by ID unless the kind says otherwise; `hactl get <kind> <id>` SHALL print one object with the full detail, or fail with `not_found`. Items SHALL refer to related items by ID, and absent fields SHALL be left out, never `null`. Context and connection errors SHALL occur before anything is printed.

#### Scenario: List
- **GIVEN** areas `living` and `kitchen`
- **WHEN** running `hactl get areas`
- **THEN** it prints an array with `kitchen` first, then `living`

#### Scenario: Unknown ID
- **WHEN** running `hactl get entities light.nope`
- **THEN** it fails with `not_found` naming the entity, and standard output is empty

### Requirement: Bounded lists and counts
Every `hactl get` list command SHALL accept `--limit <n>` (keeping the first `n` sorted
matches) and `--count` (printing `{ "count": <n> }` for the total matching items).
Combining both flags, or combining either with a positional ID, SHALL fail with
`usage_error` before connecting.

#### Scenario: Count only
- **GIVEN** 12 lights exist
- **WHEN** running `hactl get entities --domain light --count`
- **THEN** it prints `{ "count": 12 }`

#### Scenario: Limit with count
- **WHEN** running `hactl get entities --limit 5 --count`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: Limit with ID
- **WHEN** running `hactl get entities light.kitchen --limit 5`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Entities
An entity summary SHALL have `id`, `name`, `state`, `area`, `areaFrom`, `device`, `integration` and `disabled` when available; one entity adds `labels`, `attributes`, `lastChanged`, `hidden`, `aliases`, `icon` and `entityCategory`. `area` SHALL be the entity's own area, else its device's, with `areaFrom` saying which. The list SHALL hold every entity with a state, and with `--all` also registry-only entities, which have no `state`.

#### Scenario: Area from the device
- **GIVEN** entity `light.kitchen` has no area, and its device is in `kitchen`
- **WHEN** running `hactl get entities light.kitchen`
- **THEN** its `area` is `kitchen`, and `areaFrom` is `device`

#### Scenario: All entities
- **GIVEN** `sensor.unused` is disabled and has no state
- **WHEN** running `hactl get entities --all`
- **THEN** `sensor.unused` is listed with `disabled: true` and no `state`

### Requirement: Filter entities
`hactl get entities` SHALL accept `--domain`, `--area`, `--device`, `--floor`, `--label`, `--state` (exact state) and `--search` (case-insensitive substring of ID, name, area or integration), all applying together; `--floor` matches through the entity's area and `--label` only its own labels. An unregistered area, device, floor or label SHALL fail with `not_found`; filters matching nothing print an empty list.

#### Scenario: Lights in the kitchen
- **WHEN** running `hactl get entities --domain light --area kitchen`
- **THEN** it prints only `light.*` entities whose area is `kitchen`

#### Scenario: Unknown filter value
- **WHEN** running `hactl get entities --area foo`
- **THEN** it fails with `not_found` naming the area

### Requirement: Registry items
`hactl get devices` SHALL print `id`, `integrations`, `name`, `area`, `manufacturer`, `model`, `via` and `entryType`, one device adding `labels` and `disabled`, and accept `--area`. Areas SHALL have `id`, `name` and `floor`, floors `id`, `name` and `level`, labels `id`, `name` and `description`; one item adds `labels` (areas), `aliases`, `icon` and `color` (labels) where HA has them.

#### Scenario: Device behind a bridge
- **GIVEN** a lamp is connected through a bridge device `b1`
- **WHEN** running `hactl get devices`
- **THEN** the lamp's summary has `via: "b1"`

#### Scenario: Single label
- **GIVEN** label `night` with color `blue`
- **WHEN** running `hactl get labels night`
- **THEN** it prints `night` with `name` and `color`

### Requirement: Integrations
`hactl get integrations` SHALL list config entries as `{ id, domain, title, state, reason, disabled }`, sorted by entry ID, and accept `--domain` and `--status`, which match exact values and combine. One entry SHALL add `source`, `supportsUnload` and `supportsReconfigure`.

#### Scenario: Filter failed integrations
- **GIVEN** a config entry for `mqtt` has state `setup_error` and `hue` has state `loaded`
- **WHEN** running `hactl get integrations --status setup_error`
- **THEN** it prints only the `mqtt` entry with `state: "setup_error"`

#### Scenario: Unknown integration entry
- **WHEN** running `hactl get integrations nope`
- **THEN** it fails with `not_found` naming `nope`

### Requirement: Repairs issues
`hactl get repairs` SHALL list Repairs issues as `{ id, domain, issueId, severity, isFixable, ignored, created, translationKey, translationPlaceholders }`, `id` being `<domain>/<issue_id>`, and accept `--domain` and `--severity <warning|error|critical>`; another severity SHALL fail with `usage_error` before connecting.

#### Scenario: Critical repairs
- **GIVEN** a `critical` repair issue `mqtt/broker_deprecated` exists
- **WHEN** running `hactl get repairs --severity critical`
- **THEN** it prints `mqtt/broker_deprecated` with `severity: "critical"`

### Requirement: Automations, scripts and scenes
`hactl get automations|scripts|scenes [id]` SHALL list `{ id, entity, name, state, lastTriggered, hash }` summaries sorted by `entity`, omitting absent fields; YAML-defined items have no `hash`. For an editor config ID it SHALL print that summary plus `config`, exactly the body `hactl apply` accepts, or fail with `not_found`. Help SHALL say that `related` and `traces` take the `entity` value.

#### Scenario: Inspect one automation
- **GIVEN** automation `evening_lights` exists with entity `automation.evening_lights`
- **WHEN** running `hactl get automations evening_lights`
- **THEN** it prints its `id`, `entity`, `name`, `state`, `lastTriggered`, `hash` and `config`

#### Scenario: YAML-defined automation in the list
- **GIVEN** automation `automation.hall_motion` is defined in YAML with ID `hall_motion`
- **WHEN** running `hactl get automations`
- **THEN** its summary has `id` and `entity` but no `hash`

### Requirement: Dashboards
`hactl get dashboards` SHALL list named dashboards as `{ id, title, mode }` sorted by `id` (the URL path). `hactl get dashboards <url-path>` SHALL print `{ id, mode, hash, title, icon, sidebar, requireAdmin, config }`, where everything after `hash` is exactly the file `hactl apply dashboard` accepts, `config` omitted when no body is saved. An unlisted path SHALL fail with `not_found`; in recovery mode body reads SHALL fail with `ha_error`.

#### Scenario: Dashboard without a body
- **GIVEN** storage dashboard `wall-tablet` has no saved body
- **WHEN** running `hactl get dashboards wall-tablet`
- **THEN** it prints its metadata and `hash` without `config`

### Requirement: Custom components
`hactl get components` SHALL list the domains under `custom_components` on the instance, and `hactl get components <domain>` SHALL print `{ id, hash, files }` with `files` the sorted `{ path, sha256 }` manifest, ignoring `__pycache__` folders and `.pyc` files. Both SHALL use the active context's SSH route and fail with `ssh_not_configured` without one; an absent domain SHALL fail with `not_found`.

#### Scenario: Inspect a component
- **GIVEN** `custom_components/my_integration` holds `__init__.py` and `manifest.json`
- **WHEN** running `hactl get components my_integration`
- **THEN** it prints both files with their digests and the manifest `hash`

#### Scenario: No SSH
- **GIVEN** the active context has no `ssh`
- **WHEN** running `hactl get components`
- **THEN** it fails with `ssh_not_configured`

### Requirement: Helpers
`hactl get helpers` SHALL list helpers of the domains `hactl apply helper` supports as `{ id, entity, name, hash }` sorted by `id` (`<domain>.<id>`); YAML-defined helpers have no `hash`. `hactl get helpers <domain>.<id>` SHALL print `{ id, entity, hash, config }` for a UI-created helper, `config` being exactly the file `apply` accepts, and fail with `not_found` otherwise.

#### Scenario: One helper
- **WHEN** running `hactl get helpers input_boolean.guest_mode`
- **THEN** it prints its `id`, `entity`, `hash` and `config`

### Requirement: Energy singleton
Unlike a collection, `hactl get energy` SHALL return one `{ id: "preferences", hash, config }` without an ID argument, list flags or SSH. `config` SHALL contain the ordered `energy_sources`, `device_consumption`, `device_consumption_water` and `device_consumption_gas` lists, with absent lists normalized to empty. Hash only this canonical file form, excluding generated source fields when derived from power configuration.

#### Scenario: Additional preference sections
- **WHEN** HA returns extra top-level sections
- **THEN** exclude them from the managed form and report their sorted names in `unmanaged` alongside `config`, omitting `unmanaged` if empty

#### Scenario: No preferences yet
- **WHEN** HA specifically reports no preferences
- **THEN** fail `not_found` with a hint to initialize via apply, not a fabricated empty dashboard

#### Scenario: Missing capability
- **WHEN** HA does not recognize the Energy command or returns malformed managed data
- **THEN** fail `ha_error` without treating the dashboard as absent or returning a partial object
