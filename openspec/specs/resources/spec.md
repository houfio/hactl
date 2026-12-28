# resources Specification

## Purpose

List and inspect Home Assistant resources by ID and export editable documents or original package source without acquiring workspace ownership.

## Requirements

### Requirement: Get lists and items
For collections, `hactl get <kind>` SHALL read the active context, without SSH except for components and packages, and print a JSON array of summaries sorted by ID unless the kind says otherwise; `hactl get <kind> <id>` SHALL print one object with the full detail, or fail with `not_found`. Items SHALL refer to related items by ID, and absent fields SHALL be left out, never `null`. Context and connection errors SHALL occur before anything is printed.

#### Scenario: List
- **GIVEN** areas `living` and `kitchen`
- **WHEN** running `hactl get area`
- **THEN** it prints an array with `kitchen` first, then `living`

#### Scenario: Unknown ID
- **WHEN** running `hactl get entity light.nope`
- **THEN** it fails with `not_found` naming the entity, and standard output is empty

### Requirement: Bounded lists and counts
Every `hactl get` list command SHALL accept `--limit <n>` (keeping the first `n` sorted
matches) and `--count` (printing `{ "count": <n> }` for the total matching items).
Combining both flags, or combining either with a positional ID, SHALL fail with
`usage_error` before connecting.

#### Scenario: Count only
- **GIVEN** 12 lights exist
- **WHEN** running `hactl get entity --domain light --count`
- **THEN** it prints `{ "count": 12 }`

#### Scenario: Limit with count
- **WHEN** running `hactl get entity --limit 5 --count`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: Limit with ID
- **WHEN** running `hactl get entity light.kitchen --limit 5`
- **THEN** it fails with `usage_error` and opens no connection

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

### Requirement: Filter entities
`hactl get entity` SHALL accept `--domain`, `--area`, `--device`, `--floor`, `--label`, `--state` (exact state) and `--search` (all words across ID, name, area ID or name and integration), all applying together; `--floor` matches through the entity's area and `--label` only its own labels. An unregistered area, device, floor or label SHALL fail with `not_found`; filters matching nothing print an empty list.

#### Scenario: Lights in the kitchen
- **WHEN** running `hactl get entity --domain light --area kitchen`
- **THEN** it prints only `light.*` entities whose area is `kitchen`

#### Scenario: Unknown filter value
- **WHEN** running `hactl get entity --area foo`
- **THEN** it fails with `not_found` naming the area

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

### Requirement: Integrations
`hactl get integration` SHALL list config entries as `{ id, domain, title, state, reason, disabled }`, sorted by entry ID, and accept `--domain` and `--status`, which match exact values and combine. One entry SHALL add `source`, `supportsOptions`, `supportsUnload` and `supportsReconfigure`. Help SHALL show how to reload an entry with `hactl call`.

#### Scenario: Filter failed integrations
- **GIVEN** a config entry for `mqtt` has state `setup_error` and `hue` has state `loaded`
- **WHEN** running `hactl get integration --status setup_error`
- **THEN** it prints only the `mqtt` entry with `state: "setup_error"`

#### Scenario: Unknown integration entry
- **WHEN** running `hactl get integration nope`
- **THEN** it fails with `not_found` naming `nope`

### Requirement: Repairs issues
`hactl get repair` SHALL list Repairs issues as `{ id, domain, issueId, severity, isFixable, ignored, created, translationKey, translationPlaceholders }`, `id` being `<domain>/<issue_id>`, and accept `--domain` and `--severity <warning|error|critical>`; another severity SHALL fail with `usage_error` before connecting.

#### Scenario: Critical repairs
- **GIVEN** a `critical` repair issue `mqtt/broker_deprecated` exists
- **WHEN** running `hactl get repair --severity critical`
- **THEN** it prints `mqtt/broker_deprecated` with `severity: "critical"`

### Requirement: Automations, scripts and scenes
`hactl get automation|script|scene [id]` SHALL list `{ id, entity, name, state, lastTriggered, hash }` summaries sorted by `entity`, omitting absent fields; YAML-defined items have no `hash`. For an editor config ID it SHALL print that summary plus `config`, exactly the body `hactl apply` accepts, or fail with `not_found`. Help SHALL distinguish editor IDs from runtime entities as in [CLI addressing](../cli/spec.md#requirement-resource-addressing).

#### Scenario: Inspect one automation
- **GIVEN** automation `evening_lights` exists with entity `automation.evening_lights`
- **WHEN** running `hactl get automation evening_lights`
- **THEN** it prints its `id`, `entity`, `name`, `state`, `lastTriggered`, `hash` and `config`

#### Scenario: YAML-defined automation in the list
- **GIVEN** automation `automation.hall_motion` is defined in YAML with ID `hall_motion`
- **WHEN** running `hactl get automation`
- **THEN** its summary has `id` and `entity` but no `hash`

### Requirement: Dashboards
`hactl get dashboard` SHALL list named dashboards as `{ id, title, mode }` sorted by `id` (the URL path). `hactl get dashboard <url-path>` SHALL print `{ id, mode, hash, title, icon, sidebar, requireAdmin, config }`, where everything after `hash` is exactly the file `hactl apply dashboard` accepts, `config` omitted when no body is saved. An unlisted path SHALL fail with `not_found`; in recovery mode body reads SHALL fail with `ha_error`.

#### Scenario: Dashboard without a body
- **GIVEN** storage dashboard `wall-tablet` has no saved body
- **WHEN** running `hactl get dashboard wall-tablet`
- **THEN** it prints its metadata and `hash` without `config`

### Requirement: Custom components
`hactl get component` SHALL list the domains under `custom_components` on the instance, and `hactl get component <domain>` SHALL print `{ id, hash, files }` with `files` the sorted `{ path, sha256 }` manifest, ignoring `__pycache__` folders and `.pyc` files. Both SHALL use the active context's SSH route and fail with `ssh_not_configured` without one; an absent domain SHALL fail with `not_found`.

#### Scenario: Inspect a component
- **GIVEN** `custom_components/my_integration` holds `__init__.py` and `manifest.json`
- **WHEN** running `hactl get component my_integration`
- **THEN** it prints both files with their digests and the manifest `hash`

#### Scenario: No SSH
- **GIVEN** the active context has no `ssh`
- **WHEN** running `hactl get component`
- **THEN** it fails with `ssh_not_configured`

### Requirement: Helpers
`get helper` SHALL return ID-sorted `{ id, domain, name, source, entities }` summaries, omitting unknown names. Use sorted unique owned IDs. Storage and known YAML records retain `<domain>.<id>`; only storage adds `hash` and on detail `config` (the editable file form). Detail by listed ID SHALL return that helper even when read-only; missing IDs fail `not_found`. Reads SHALL NOT start flows or download diagnostics.

#### Scenario: One helper
- **WHEN** running `hactl get helper input_boolean.guest_mode` for a storage helper
- **THEN** return its summary plus the exact editable `config` without `id` inside the document

#### Scenario: Storage helper after rename
- **WHEN** inspecting a renamed storage helper
- **THEN** its stable ID and hash remain, `source` is `storage` and `entities` lists the current entity instead of a singular `entity` field

#### Scenario: YAML definition
- **WHEN** a known YAML input boolean is inspected
- **THEN** return `source: yaml` without hash or editable settings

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

### Requirement: Collection text filters
Collections in [ranked search](../discovery/spec.md#requirement-cross-resource-search) SHALL accept `--search` with the same metadata fields and word matching. Combine with structured filters before counting or limiting. Preserve native summaries, order and visibility without ranking or a default limit. Blank queries SHALL fail offline with `usage_error`, including for helpers.

#### Scenario: Different fields
- **WHEN** filtering devices by a word from the name and a word from its area name
- **THEN** return devices matching both, in collection order without scores

### Requirement: HA helper classification
HA-classified helper entries SHALL appear once as `<domain>.<entry_id>` with `source: config_entry`, even with no live entities. Detail SHALL include `configEntry`, state and available `supportsOptions`. Unclaimed, non-restored entities reliably identified as helper-backed SHALL use `entity:<entity_id>` and `source: entity` when no configuration ID is known. Do not infer package ownership or duplicate entries.

#### Scenario: Tariff meter
- **WHEN** an entry owns a selector and two sensors, including one disabled sensor
- **THEN** one helper lists all three IDs; entity detail links to the same ID used by `get integration` and `related integration`

#### Scenario: Setup failed
- **WHEN** a helper entry has no registered entities
- **THEN** return `entities: []` and expose the entry state on detail

### Requirement: Helper filtering
`get helper` SHALL combine exact integration `--domain` with the collection text filter. Help SHALL distinguish complete storage documents from read-only discovery and explain entry and entity navigation. Ranked search SHALL use the same helper identities.

#### Scenario: Search by sensor
- **WHEN** `get helper --domain utility_meter --search PEAK --count` matches two entities of one meter
- **THEN** report a count of one

### Requirement: Native package directory
Package operations other than initialization SHALL use the active SSH config directory and require `packages: !include_dir_named packages` directly under `homeassistant` with an existing flat directory. Use lowercase HA slug IDs as filenames without extension. Reject `secrets`, unsafe paths, links, nested YAML and ambiguous or unsupported layouts. Never change the include or follow it outside that directory.

#### Scenario: Missing setup
- **WHEN** applying a package without the layout
- **THEN** refuse without enabling packages implicitly

#### Scenario: Ambiguous loading
- **WHEN** another directory below `packages` contains a same-named YAML file
- **THEN** fail with `config_error` instead of reading or overwriting a shadowed definition

#### Scenario: Unsupported include
- **WHEN** the user configured `!include_dir_merge_named` instead
- **THEN** explain the supported layout without changing the main configuration

### Requirement: Inspect original source
`get package` SHALL list IDs; `get package <id>` SHALL return `{ id, path, size, hash }` with config-relative path and byte count. `--source` requires exactly one ID without filters or list options and SHALL export UTF-8 source without reformatting or appending a newline. Reject incompatible flags with `usage_error`. Fail closed rather than export modified content if token redaction would change the source.

#### Scenario: Exact round trip
- **WHEN** piping `get package heating --source` to `apply package heating --file - --dry-run` without intervening edits
- **THEN** report `noop` even for comments, CRLF and a missing final newline

### Requirement: Editable JSON export
Every kind taking a JSON-compatible `apply --file` document SHALL support `get <kind> [id] --config`. Print only the editable JSON document using the same file form as pull. Do not create files or acquire ownership. Omit the ID for singletons only. Reject missing collection IDs, filters, list flags, diagnostics and unsupported kinds with `usage_error` before connecting. Fail with `not_found` for missing items or `conflict` for read-only items, without emitting a partial document.

#### Scenario: Edit without a workspace
- **WHEN** an unchanged editable JSON document is exported and piped to its matching `apply --file - --dry-run`
- **THEN** the operation is `noop` without creating a lock or writing to HA

### Requirement: Recorder statistic metadata
`get statistic [id]` SHALL expose read-only Recorder metadata, including external and historical IDs without live entities. Return `id`, `source`, optional `name`, optional `unit` (HA display unit, otherwise stored unit), `mean` (`none`, `arithmetic` or `circular`) and boolean `sum`. Detail adds `storedUnit` and `unitClass` when known. Help for Energy and statistics SHALL show how to discover IDs and use them with `history --period`.

#### Scenario: External accumulation
- **GIVEN** a statistic `meter:import` with no entity, name or mean, supporting sums in kWh
- **WHEN** running `hactl get statistic meter:import`
- **THEN** return its exact ID, source, `unit: "kWh"`, `mean: "none"` and `sum: true`, omitting `name`

#### Scenario: Circular measurement
- **WHEN** inspecting a wind direction statistic with a circular mean and no sums
- **THEN** return `mean: "circular"` and `sum: false`

### Requirement: Statistic collection filters
`get statistic` SHALL combine exact `--source` and `--unit` filters with the shared `--search` word matching across ID, name, source and output unit before counting or limiting. Reject these filters with an individual ID offline with `usage_error`.

#### Scenario: Display units determine matches
- **GIVEN** one matching statistic stored in Wh but displayed in kWh
- **WHEN** running `hactl get statistic --source recorder --unit kWh --search solar --count`
- **THEN** print `{"count":1}` without querying samples

#### Scenario: Filters on detail
- **WHEN** running `hactl get statistic meter:import --unit kWh`
- **THEN** fail before connecting with `usage_error`

### Requirement: Browse media
`hactl get media` SHALL list the instance's media sources, and `hactl get media <id>` SHALL print one folder as an object with its `children`. Both SHALL keep HA's order. Items SHALL have `id` and `title`, `type` as HA labels it, and `playable` and `expandable` only when true. A folder SHALL add `notShown` when HA hides items. No SSH or admin token is required.

#### Scenario: Find a recording
- **GIVEN** an integration offers a folder with recordings
- **WHEN** following `id` values from `hactl get media` down to that folder
- **THEN** each recording is listed in HA's order with the `id` that `hactl download` takes

#### Scenario: Both a file and a folder
- **WHEN** HA offers an item that can be opened as a folder and played
- **THEN** it has both `expandable: true` and `playable: true`

#### Scenario: Unfamiliar integration
- **WHEN** a custom integration provides a media source
- **THEN** it is listed and browsed like any other

### Requirement: Media browsing failures
An ID that does not start with `media-source://` SHALL fail with `usage_error` before connecting. When HA cannot open an ID as a folder, the command SHALL fail with `ha_error` carrying HA's message, because HA does not say whether the item is missing or is a file. The hint SHALL name `hactl download` and browsing from the parent folder. Preview addresses SHALL NOT be printed. HA SHALL get up to 60 seconds to answer, as integrations can query a recorder or cloud service first.

#### Scenario: Browse a file
- **WHEN** running `hactl get media` with the ID of an image file
- **THEN** it fails with `ha_error`, prints nothing on standard output and points to `hactl download`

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
