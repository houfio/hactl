# discovery Specification

## Purpose

Lets a person or AI agent orient themselves in a Home Assistant instance in one call, locate resources by free-text query without dumping full registries, and inspect relationships between resources, while strictly only reading.

## Requirements

### Requirement: Instance overview
`overview` SHALL take no flags or SSH and report JSON: `version`, `state`, `counts` (entities with state, devices, areas, floors, labels, services, pendingUpdates), sorted `domains` (`domain`, `total`, nonzero `unavailable` and `unknown`), `unhealthyIntegrations` (`id`, `domain`, `title`, `state`, optional `reason`) and `repairs` (non-ignored `total`, `bySeverity` when nonempty). Omit refused or unsupported sections and name them in `unavailable`.

#### Scenario: Healthy instance
- **GIVEN** an instance with 3 lights (1 unavailable), 2 areas, all integrations loaded, and no repairs
- **WHEN** running `hactl overview`
- **THEN** it prints `version`, `state`, `counts`, `domains` with `light` having `total: 3` and `unavailable: 1`, `unhealthyIntegrations: []` and `repairs: { "total": 0 }`

#### Scenario: Failed integration
- **GIVEN** a config entry for `mqtt` is in state `setup_error` with reason `Cannot connect`
- **WHEN** running `hactl overview`
- **THEN** `unhealthyIntegrations` includes that entry with `domain: "mqtt"`, `state: "setup_error"`, and `reason: "Cannot connect"`

#### Scenario: Unsupported repairs section
- **GIVEN** the instance returns `unknown_command` for `repairs/list_issues`
- **WHEN** running `hactl overview`
- **THEN** `repairs` is omitted and `unavailable` includes `"repairs"`

#### Scenario: Context without SSH
- **GIVEN** the active context has no `ssh`
- **WHEN** running `hactl overview`
- **THEN** it succeeds without any SSH call

#### Scenario: Available updates
- **WHEN** one update entity is `on`, one is `off` and one is unavailable
- **THEN** `counts.pendingUpdates` is 1, counting only `update` entities in state `on` without starting a configuration check

### Requirement: Cross-resource search
`search <query>` SHALL rank entity, device, area, floor, label, service, integration, automation, script, scene, helper and dashboard hits. Return `[{kind,id,name,state,area,score}]` without absent fields, ordered by descending score then ascending ID then kind. Score a case-insensitive exact ID 4, ID prefix 3, exact name 2 and other matches 1. Reject blank queries offline with `usage_error`.

#### Scenario: Multi-token search
- **GIVEN** entity `light.kitchen_ceiling` named `Ceiling` in area `kitchen`
- **WHEN** running `hactl search "kitchen ceiling"`
- **THEN** `light.kitchen_ceiling` appears near the top of the result array with `kind: "entity"`

#### Scenario: Config entry by domain
- **GIVEN** a config entry of domain `mqtt` titled `Broker`
- **WHEN** running `hactl search mqtt --kind integration`
- **THEN** it prints that entry with `kind: "integration"`, its entry ID as `id` and `name: "Broker"`

#### Scenario: Empty query
- **WHEN** running `hactl search "   "`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Search filters and bounds
`search` SHALL narrow inventories before reading with repeatable `--kind <kind>` and cap ranked hits with `--limit <n>` (default 20). Search entities with state and enabled devices. Only return editor hits with a retrievable stored config ID, not YAML-only definitions. Unknown or unsupported kinds and `--type` fail offline with `usage_error`.

#### Scenario: Type filter and limit
- **WHEN** running `hactl search light --kind entity --kind service --limit 5`
- **THEN** it prints at most 5 matches whose `kind` is `entity` or `service`

#### Scenario: Invalid type
- **WHEN** running `hactl search light --kind bogus`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Related resources
`related <kind> <id>` SHALL return HA relationships grouped by nonempty kind with sorted, unique IDs. Accept entity, device, area, floor, label, integration (entry ID), automation, script and scene per [resource addressing](../cli/spec.md#requirement-resource-addressing). Resolve editor IDs through runtime metadata. Unsupported kinds fail offline with `usage_error`, unknown or unmapped inputs with `not_found`, ambiguous inputs with `conflict`.

#### Scenario: Entity relationships
- **GIVEN** `light.kitchen` belongs to device `8f3c`, area `kitchen`, and is referenced by `automation.evening_lights` with config ID `evening`
- **WHEN** running `hactl related entity light.kitchen`
- **THEN** it prints an object with `device: ["8f3c"]`, `area: ["kitchen"]`, and `automation: ["evening"]`

#### Scenario: Config entry relationships
- **GIVEN** config entry `01ABC` provides `sensor.outdoor`
- **WHEN** running `hactl related integration 01ABC`
- **THEN** its `entity` array holds `sensor.outdoor`, config entry IDs are listed under `integration` and integration domains under `domain`

#### Scenario: Unsupported kind
- **WHEN** running `hactl related widget foo`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: Runtime-only relationship
- **WHEN** a related scene has no config ID
- **THEN** include its runtime ID under `entity`, not a fabricated `scene` ID

#### Scenario: Renamed runtime entity
- **WHEN** `related automation evening` resolves to `automation.after_dark`
- **THEN** return relationships of that runtime entity without assuming `automation.evening`

### Requirement: Metadata matching
Search and collection text filters SHALL match every whitespace-separated word as a case-insensitive substring across ID, name, area ID and name, entity integration, descriptions, area/floor aliases, entry titles and domains where applicable. Also match editor runtime entities, helper entity IDs and dashboard titles. Do not match document contents by default.

#### Scenario: One helper, multiple entities
- **WHEN** two owned entity IDs match the query
- **THEN** return one helper hit with its helper ID, not two helper hits

### Requirement: Stored document scan
Configuration search, reverse references and deployed reference validation SHALL cover listed editor-managed automations, scripts and scenes and named storage dashboards with saved bodies. Exclude YAML-only, missing bodies and filesystem sources. Do not use SSH or evaluate templates. Help SHALL state coverage and admin prerequisites. Refused or failed reads must fail without partial results, not imply no matches.

#### Scenario: Refused dashboard read
- **WHEN** a selected dashboard body cannot be read due to permissions after matching a script
- **THEN** fail without printing the script hit or any body

### Requirement: Configuration search
`search <query> --config` SHALL restrict the stored document scan by `--kind` and match all words within a single string value, case-insensitively. Return one ranked hit per document with additional sorted unique `paths` (dot-separated keys and zero-based `[index]`), never matching values or snippets. Use metadata scores for matching documents, otherwise score 1. Reject unsupported kinds offline.

#### Scenario: Template text
- **WHEN** `search sensor.outdoor --config --kind script` matches two template fields of a script
- **THEN** return one script hit with both paths and no template contents, without reading dashboards

### Requirement: Literal reference evidence
Literal reference checks SHALL recognize entity, area, device, floor, label and service IDs in reference fields, including list values. Skip Jinja expressions and entity keywords `all` and `none`. A text match alone is not a reference. Report the field path with dot-separated keys and zero-based sequence indexes.

#### Scenario: Display text is not a dependency
- **WHEN** a card title and its entity field contain the same entity ID
- **THEN** only the entity field supplies reference evidence

#### Scenario: Dashboard statistic sources
- **WHEN** a `statistic` card's `entity` or a `statistics-graph` card's `entities` entry (string or object with `entity`) names an external `source:id`
- **THEN** check Recorder metadata, not samples, and report a missing `statistic` with its field path and ID only if the lookup succeeds without that ID
- **AND** a failed lookup aborts validation; entity-only fields still require an entity

#### Scenario: Entity-backed charts
- **WHEN** a statistic source uses an entity ID
- **THEN** accept a live entity or a retained Recorder series, reporting a missing entity if neither exists

### Requirement: Reverse references
`related <kind> <id> --references` SHALL return only literal references to that target from the stored document scan as unique `[{kind,id,path}]` rows sorted by source kind, ID and path. Accept literal target kinds only, including service, and reject others offline with `usage_error`. Allow a missing target so broken references can be investigated. Return `[]` for no evidence.

#### Scenario: Investigate a removed entity
- **WHEN** a stored automation still targets a removed entity and a script only mentions it in Jinja
- **THEN** `related entity sensor.removed --references` returns the automation ID and field path only

### Requirement: Explicit statistic search
`search` SHALL include statistic metadata only when `--kind statistic` is requested. Match the same fields as [statistic collection filters](../resources/spec.md#requirement-statistic-collection-filters), using normal ranking and one shared limit across selected kinds. Never read samples. Help SHALL distinguish opt-in kinds from defaults. Statistics are not configuration documents.

#### Scenario: Recorder is optional
- **WHEN** running `hactl search solar` on an installation without Recorder
- **THEN** search the default inventories without requesting statistics

#### Scenario: Shared ID across inventories
- **GIVEN** an entity and statistic both named by ID `sensor.solar`
- **WHEN** running `hactl search sensor.solar --kind statistic --kind entity --limit 2`
- **THEN** return two exact hits, entity then statistic, each usable with `get` unchanged

#### Scenario: No configuration scan
- **WHEN** running `hactl search solar --kind statistic --config`
- **THEN** fail with `usage_error` without connecting
