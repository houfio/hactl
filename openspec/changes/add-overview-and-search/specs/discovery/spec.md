# discovery Specification

## Purpose

Lets a person or AI agent orient themselves in a Home Assistant instance in one call, locate resources by free-text query without dumping full registries, and inspect relationships between resources, while strictly only reading.

## ADDED Requirements

### Requirement: Instance overview
`hactl overview` SHALL read from the active context without SSH and print one compact JSON object with `version`, `state`, `counts` (`entities`, `devices`, `areas`, `floors`, `labels`, `services`), `domains` (sorted `{ domain, total, unavailable, unknown }`, zero counts omitted), `unhealthyIntegrations` (`id`, `domain`, `title`, `state`, `reason`), and `repairs` (`total`, `bySeverity`). Any refused or unsupported section (`integrations`, `repairs`) is omitted and named in `unavailable`.

#### Scenario: Healthy instance
- **GIVEN** an instance with 3 lights (1 unavailable), 2 areas, all integrations loaded, and no repairs
- **WHEN** the user runs `hactl overview`
- **THEN** it prints `version`, `state`, `counts`, `domains` with `light` having `total: 3` and `unavailable: 1`, `unhealthyIntegrations: []`, and `repairs: { "total": 0 }`

#### Scenario: Failed integration
- **GIVEN** a config entry for `mqtt` is in state `setup_error` with reason `Cannot connect`
- **WHEN** the user runs `hactl overview`
- **THEN** `unhealthyIntegrations` includes that entry with `domain: "mqtt"`, `state: "setup_error"`, and `reason: "Cannot connect"`

#### Scenario: Unsupported repairs section
- **GIVEN** the instance returns `unknown_command` for `repairs/list_issues`
- **WHEN** the user runs `hactl overview`
- **THEN** `repairs` is omitted and `unavailable` includes `"repairs"`

#### Scenario: Context without SSH
- **GIVEN** the active context has no `ssh`
- **WHEN** the user runs `hactl overview`
- **THEN** it succeeds without any SSH call

### Requirement: Cross-resource search
`hactl search <query>` SHALL search entities, devices, areas, floors, labels and services on the active context using case-insensitive whitespace-tokenized matching across ids, names, aliases, areas and descriptions, and print a JSON array of `{ type, id, name, state, area, score }` (omitting absent fields) ordered by descending match relevance then ascending `id`. An empty or whitespace-only query SHALL fail with `usage_error` without opening a connection.

#### Scenario: Multi-token search
- **GIVEN** entity `light.kitchen_ceiling` named `Ceiling` in area `kitchen`
- **WHEN** the user runs `hactl search "kitchen ceiling"`
- **THEN** `light.kitchen_ceiling` appears near the top of the result array with `type: "entity"`

#### Scenario: Empty query
- **WHEN** the user runs `hactl search "   "`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Search filters and bounds
`hactl search` SHALL accept repeatable `--type <entity|device|area|floor|label|service>` to narrow searched resource kinds, `--limit <n>` (default 20, whole number >= 1) to cap results, and `--all` to include every registry-only entity (matching `get entities --all`) and disabled devices. Invalid `--type` or `--limit` values SHALL fail with `usage_error` without opening a connection.

#### Scenario: Type filter and limit
- **WHEN** the user runs `hactl search light --type entity --type service --limit 5`
- **THEN** it prints at most 5 matches whose `type` is `entity` or `service`

#### Scenario: Invalid type
- **WHEN** the user runs `hactl search light --type bogus`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Related resources
`hactl related <kind> <id>` SHALL query HA's `search/related` WebSocket API for `kind` in `entity`, `device`, `area`, `floor`, `label`, `automation`, `script` or `scene` and print a JSON object mapping each non-empty related kind to a sorted array of ids. An unsupported `kind` SHALL fail with `usage_error` without opening a connection; an unknown `id` SHALL fail with `not_found`.

#### Scenario: Entity relationships
- **GIVEN** `light.kitchen` belongs to device `8f3c`, area `kitchen`, and is referenced by `automation.evening_lights`
- **WHEN** the user runs `hactl related entity light.kitchen`
- **THEN** it prints an object with `device: ["8f3c"]`, `area: ["kitchen"]`, and `automation: ["automation.evening_lights"]`

#### Scenario: Unsupported kind
- **WHEN** the user runs `hactl related widget foo`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Self-describing help
`hactl overview --help`, `hactl search --help` and `hactl related --help` SHALL document every flag, argument, output shape, default limit, and that the command only reads.

#### Scenario: Help
- **WHEN** the user runs `hactl search --help`
- **THEN** it describes `<query>`, `--type`, `--limit`, `--all`, the output fields, and that it only reads
