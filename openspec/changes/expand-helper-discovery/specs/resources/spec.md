# Spec Delta

## MODIFIED Requirements

### Requirement: Entities
An entity summary SHALL have `id`, `name`, `state`, `area`, `areaFrom`, `device`, `integration` and `disabled` when available; one entity adds `configEntry` (owning entry ID when known), `labels`, `attributes`, `lastChanged`, `hidden`, `aliases`, `icon` and `entityCategory`. `area` SHALL be the entity's own area, else its device's, with `areaFrom` saying which. The list SHALL hold every entity with a state, and with `--all` also registry-only entities, which have no `state`.

#### Scenario: Area from the device
- **GIVEN** entity `light.kitchen` has no area, and its device is in `kitchen`
- **WHEN** running `hactl get entities light.kitchen`
- **THEN** its `area` is `kitchen`, and `areaFrom` is `device`

#### Scenario: All entities
- **GIVEN** `sensor.unused` is disabled and has no state
- **WHEN** running `hactl get entities --all`
- **THEN** `sensor.unused` is listed with `disabled: true` and no `state`

### Requirement: Integrations
`hactl get integrations` SHALL list config entries as `{ id, domain, title, state, reason, disabled }`, sorted by entry ID, and accept `--domain` and `--status`, which match exact values and combine. One entry SHALL add `source`, `supportsOptions`, `supportsUnload` and `supportsReconfigure`.

#### Scenario: Filter failed integrations
- **GIVEN** a config entry for `mqtt` has state `setup_error` and `hue` has state `loaded`
- **WHEN** running `hactl get integrations --status setup_error`
- **THEN** it prints only the `mqtt` entry with `state: "setup_error"`

#### Scenario: Unknown integration entry
- **WHEN** running `hactl get integrations nope`
- **THEN** it fails with `not_found` naming `nope`

### Requirement: Helpers
`get helpers` SHALL return ID-sorted `{ id, domain, name, source, entities }` summaries, omitting unknown names. Use sorted unique owned IDs. Storage and known YAML records retain `<domain>.<id>`; only storage adds `hash` and on detail `config` (the editable file form). Detail by listed ID SHALL return that helper even when read-only; missing IDs fail `not_found`. Reads SHALL NOT start flows or download diagnostics.

#### Scenario: One helper
- **WHEN** running `hactl get helpers input_boolean.guest_mode` for a storage helper
- **THEN** return its summary plus the exact editable `config` without `id` inside the document

#### Scenario: Storage helper after rename
- **WHEN** inspecting a renamed storage helper
- **THEN** its stable ID and hash remain, `source` is `storage` and `entities` lists the current entity instead of a singular `entity` field

#### Scenario: YAML definition
- **WHEN** a known YAML input boolean is inspected
- **THEN** return `source: yaml` without hash or editable settings

### Requirement: Filter entities
`hactl get entities` SHALL accept `--domain`, `--area`, `--device`, `--floor`, `--label`, `--state` (exact state) and `--search` (all words across ID, name, area ID or name and integration), all applying together; `--floor` matches through the entity's area and `--label` only its own labels. An unregistered area, device, floor or label SHALL fail with `not_found`; filters matching nothing print an empty list.

#### Scenario: Lights in the kitchen
- **WHEN** running `hactl get entities --domain light --area kitchen`
- **THEN** it prints only `light.*` entities whose area is `kitchen`

#### Scenario: Unknown filter value
- **WHEN** running `hactl get entities --area foo`
- **THEN** it fails with `not_found` naming the area

## ADDED Requirements

### Requirement: Collection text filters
Entities, devices, areas, floors, labels, services and integrations SHALL accept `--search` with the fields and case-insensitive all-word matching of global search. Combine with structured filters before counting or limiting. Preserve native summaries, order and visibility without ranking or a default limit. Blank queries SHALL fail offline with `usage_error`, including for helpers.

#### Scenario: Different fields
- **WHEN** filtering devices by a word from the name and a word from its area name
- **THEN** return devices matching both, in collection order without scores

### Requirement: HA helper classification
HA-classified helper entries SHALL appear once as `<domain>.<entry_id>` with `source: config_entry`, even with no live entities. Detail SHALL include `configEntry`, state and available `supportsOptions`. Unclaimed, non-restored entities reliably identified as helper-backed SHALL use `entity:<entity_id>` and `source: entity` when no configuration ID is known. Do not infer package ownership or duplicate entries.

#### Scenario: Tariff meter
- **WHEN** an entry owns a selector and two sensors, including one disabled sensor
- **THEN** one helper lists all three IDs; entity detail links to the same ID used by `get integrations` and `related integration`

#### Scenario: Setup failed
- **WHEN** a helper entry has no registered entities
- **THEN** return `entities: []` and expose the entry state on detail

### Requirement: Helper filtering
`get helpers` SHALL combine exact integration `--domain` with case-insensitive `--search` matching every whitespace-separated word as a substring across ID, name and entity IDs before `--limit` or `--count`. Help SHALL distinguish complete storage documents from read-only discovery and explain entry and entity navigation. Global search SHALL NOT query the helper inventory.

#### Scenario: Search by sensor
- **WHEN** `get helpers --domain utility_meter --search PEAK --count` matches two entities of one meter
- **THEN** report a count of one
