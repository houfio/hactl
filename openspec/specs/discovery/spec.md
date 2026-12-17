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
Configuration search, deployed reverse references and deployed reference validation SHALL cover listed editor-managed automations, scripts and scenes and named storage dashboards with saved bodies. Exclude YAML-only, absent bodies and filesystem sources from this API scan. Never render templates. Only reverse references supplement this scan with package sources. Help SHALL state coverage and prerequisites. Failed reads SHALL fail without partial results.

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
`related <kind> <id> --references` SHALL return `{references,coverage}`. Accept literal target kinds including service and statistic, even for missing IDs; reject unsupported kinds offline. Return unique `{kind,id,path,evidence}` locations with workspace-relative `file` for local sources, package-relative location for deployed packages and one-based `line` where available. Sort by source kind, ID, path, line and evidence. An empty `references` array SHALL still include coverage.

#### Scenario: Investigate a removed entity
- **WHEN** a stored automation targets a removed entity and a script only mentions its ID in a template comment
- **THEN** return only the automation ID and field path as `literal` evidence, not the comment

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

### Requirement: Dependency precision
Workspace lookup SHALL include managed registry assignments. Recognize static `has_value`, `expand`, state filters and literal bracket access. Track dynamic lookups even beside known calls; ignore descriptions and routine calculations. Give precise source lines where reliable and omit uncertain line numbers.

#### Scenario: Mixed dependencies
- **WHEN** an expression combines `now()`, `states('sensor.one')` and `expand(variable)`
- **THEN** find the sensor and mark only the dynamic expansion unresolved

### Requirement: Reference source selection
`related --references` SHALL inspect deployed stored documents, managed Energy preferences, registry assignments and supported packages over configured SSH. Report missing SSH as an omission. `related --workspace` SHALL use the same [reverse references](#requirement-reverse-references) contract for present managed files under workspace rules without credentials, network or writes. With no flag use native HA relationships. Reject both together offline with `usage_error`.

#### Scenario: Local edits are distinct
- **WHEN** a dashboard uses the target only in its workspace copy
- **THEN** workspace lookup names the file and field while deployed lookup does not include it

#### Scenario: Unavailable package sources
- **WHEN** the deployed package layout is unsupported
- **THEN** identify the coverage limitation; if a configured read instead fails due to access or transport, fail the command without partial results

#### Scenario: Energy and registry parity
- **WHEN** live preferences reference a statistic and live registry records assign an area, floor or label
- **THEN** each corresponding lookup reports the managed paths and identities used by an equivalent export, without inventing local files or line numbers

#### Scenario: Missing source versus failure
- **WHEN** HA explicitly has no Energy preferences
- **THEN** count no Energy document; a confirmed unsupported integration instead limits coverage, while permission, transport or malformed required responses abort without partial output

#### Scenario: Workspace selection
- **WHEN** running `related statistic meter:import --workspace` without an active context
- **THEN** include new and unchanged managed files and packages; adding `--references` instead fails with guidance to use `--workspace` alone

### Requirement: Static template evidence
In supported template expressions, reverse lookup SHALL identify literal entity arguments to `states`, `is_state`, `state_attr` and `is_state_attr`, and direct `states.domain.object` access. Mark evidence `template` with the function or access form. Never execute Jinja, follow includes, resolve secrets or infer constructed IDs. Skip comments, raw blocks, prose and quoted code. Static discoveries supplement, not replace, structured literal references.

#### Scenario: Package expression
- **WHEN** a multiline package sensor uses `{{ states('sensor.source') | float }}` and `{{ is_state("binary_sensor.open", "on") }}`
- **THEN** each lookup identifies its call, package, YAML path and source line without disclosing template text

#### Scenario: Do not guess
- **WHEN** a template calls `states('sensor.' ~ room)` or `states(variable)`
- **THEN** report unresolved coverage, never a guessed reference or a deployment failure based on that expression

### Requirement: Reference coverage
Coverage SHALL include `source` (`workspace` or `deployed`), inspected document count, `complete`, unresolved template count and skipped sources or constructs with reasons and locations where known. Completeness refers only to supported managed documents and static forms. Set it false for missing source coverage, dynamic or unsupported expressions and unresolved tags. Help SHALL explain scope, admin and SSH prerequisites and that no matches do not prove a rename safe.

#### Scenario: Empty partial result
- **WHEN** no reference matches and a package contains an unresolved include
- **THEN** return `references: []` with incomplete coverage identifying the include location, not its contents

### Requirement: Projected reference evidence
Impact SHALL report `{targets,references,coverage}` per inspected operation. Targets are distinct `{kind,id}` identities at risk. Each [reverse reference](#requirement-reverse-references) adds `target` identifying the matched identity. Order targets by kind and ID and matches by target then normal location order. Use existing coverage fields with source `projected` over the surviving documents. Never evaluate templates or expose source text.

#### Scenario: One script with two identities
- **WHEN** a script's runtime entity has been renamed but its direct service retains the editor ID
- **THEN** list both identities and attribute entity and service matches separately

#### Scenario: Uncertain runtime identity
- **WHEN** a removal's runtime identities cannot be established, including a package with dynamic declarations
- **THEN** report known targets only and incomplete coverage with an explicit reason, even with zero matches

#### Scenario: Evidence is not proof
- **WHEN** a literal, a static template lookup and a dynamic expression occur together
- **THEN** distinguish both matches, report the unresolved expression in coverage and do not claim runtime breakage or safety

### Requirement: Alternative chart targets
For [dashboard statistic sources](#requirement-literal-reference-evidence) accepting either a live entity or Recorder series, reverse lookup SHALL find the same location once per query by either `entity` or `statistic`, independent of current inventory. Validation still requires only one alternative and reports at most one missing target per location. Help SHALL distinguish possible consumers from confirmed runtime failures.

#### Scenario: Retired source
- **GIVEN** a statistic card and a statistics graph with string and object entries naming a retired entity with retained statistics
- **WHEN** querying either target kind with `--references`
- **THEN** return all three locations for each kind; validation accepts the retained series and offline workspace lookup needs no Recorder connection

#### Scenario: Other fields retain their meaning
- **WHEN** looking up an external `source:id` in a statistic card or an entity in an ordinary entity card
- **THEN** the former matches only statistic queries and the latter only entity queries, even with a same-named series

#### Scenario: Removal does not erase history
- **WHEN** projecting removal of an entity used by a statistic card
- **THEN** attribute the card use to the removed entity once without adding the series to removed targets or claiming the chart stops working

### Requirement: Consistent evidence across representations
Equivalent managed fields SHALL yield the same target identities and evidence types in workspace, deployed and projected discovery where the source is supported. Preserve source-specific locations, omissions and selection rules. Registry metadata and managed Energy preferences SHALL contribute structured assignments only, never template hits or unresolved template counts from display text.

#### Scenario: Inert text alongside real references
- **WHEN** a registry name and Energy consumer name contain literal and dynamic template expressions
- **THEN** ignore both expressions in each representation while retaining actual assignments, price entities and statistics

#### Scenario: Active template fields
- **WHEN** the same literal expression occurs in a supported script template
- **THEN** retain static evidence in all inspected representations, including a local line when known, without making it a write blocker

### Requirement: Confirmed runtime identities
Discovery and projected evidence SHALL use the same unambiguous registry ownership for helpers and editor items. A predicted ID allowed for a selected creation SHALL NOT establish what an existing item owns or suppress an at-risk identity. Preserve [projected evidence](#requirement-projected-reference-evidence) limitations when identity is uncertain.

#### Scenario: Collision with a predicted provider
- **WHEN** a selected creation predicts the renamed runtime ID of a helper being removed
- **THEN** retain references to the confirmed old identity instead of asserting the new helper will assume it

#### Scenario: Incomplete ownership
- **WHEN** no unique registry match identifies the entity of a removed script
- **THEN** retain the known direct service, report incomplete identity coverage and do not guess a runtime entity
