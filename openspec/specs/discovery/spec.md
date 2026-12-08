# discovery Specification

## Purpose

Lets a person or AI agent orient themselves in a Home Assistant instance in one call, locate resources by free-text query without dumping full registries, and inspect relationships between resources, while strictly only reading.

## Requirements

### Requirement: Instance overview
`hactl overview` SHALL read the active context without SSH and print compact JSON: `version`, `state`, `counts` (entities with a state, devices, areas, floors, labels, services), sorted `domains` (`domain`, `total`, nonzero `unavailable` and `unknown`), `unhealthyIntegrations` (`id`, `domain`, `title`, `state`, optional `reason`), `repairs` (non-ignored `total`, `bySeverity` when nonempty) and the health lists. Refused or unsupported sections are omitted and named in `unavailable`.

#### Scenario: Healthy instance
- **GIVEN** an instance with 3 lights (1 unavailable), 2 areas, all integrations loaded, and no repairs
- **WHEN** the user runs `hactl overview`
- **THEN** it prints `version`, `state`, `counts`, `domains` with `light` having `total: 3` and `unavailable: 1`, `unhealthyIntegrations: []`, `repairs: { "total": 0 }` and that light in `unavailableEntities`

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
`hactl search <query>` SHALL find entities, devices, areas, floors, labels, services and integrations in the active context. All whitespace-separated tokens must match substrings (ignoring case) in ids, names, areas, descriptions, area/floor aliases, or a config entry's ID, title or domain. It SHALL print a JSON array of `{ type, id, name, state, area, score }` (absent fields omitted), sorted by descending score then ascending id. A blank query SHALL fail with `usage_error` before connecting.

#### Scenario: Multi-token search
- **GIVEN** entity `light.kitchen_ceiling` named `Ceiling` in area `kitchen`
- **WHEN** the user runs `hactl search "kitchen ceiling"`
- **THEN** `light.kitchen_ceiling` appears near the top of the result array with `type: "entity"`

#### Scenario: Config entry by domain
- **GIVEN** a config entry of domain `mqtt` titled `Broker`
- **WHEN** the user runs `hactl search mqtt --type integration`
- **THEN** it prints that entry with `type: "integration"`, its entry ID as `id` and `name: "Broker"`

#### Scenario: Empty query
- **WHEN** the user runs `hactl search "   "`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Search filters and bounds
`hactl search` SHALL accept repeatable `--type <entity|device|area|floor|label|service|integration>` to narrow searched resource kinds, `--limit <n>` (default 20) to cap results, and `--all` to include every registry-only entity (matching `get entities --all`) and disabled devices. Invalid `--type` values SHALL fail with `usage_error` without opening a connection.

#### Scenario: Type filter and limit
- **WHEN** the user runs `hactl search light --type entity --type service --limit 5`
- **THEN** it prints at most 5 matches whose `type` is `entity` or `service`

#### Scenario: Invalid type
- **WHEN** the user runs `hactl search light --type bogus`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Related resources
`hactl related <kind> <id>` SHALL query HA's `search/related` WebSocket API and print a JSON object mapping each non-empty related kind to sorted ids. Kinds are `entity`, `device`, `area`, `floor`, `label`, `integration`, `automation`, `script` and `scene`. `integration` takes a config entry ID; the last three take an entity id of the same domain. An unsupported kind or wrong domain SHALL fail with `usage_error` before connecting; an unknown id SHALL fail with `not_found`.

#### Scenario: Entity relationships
- **GIVEN** `light.kitchen` belongs to device `8f3c`, area `kitchen`, and is referenced by `automation.evening_lights`
- **WHEN** the user runs `hactl related entity light.kitchen`
- **THEN** it prints an object with `device: ["8f3c"]`, `area: ["kitchen"]`, and `automation: ["automation.evening_lights"]`

#### Scenario: Config entry relationships
- **GIVEN** config entry `01ABC` provides `sensor.outdoor`
- **WHEN** the user runs `hactl related integration 01ABC`
- **THEN** its `entity` array holds `sensor.outdoor`, config entry IDs are listed under `integration` and integration domains under `domain`

#### Scenario: Unsupported kind
- **WHEN** the user runs `hactl related widget foo`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Overview health lists
`unavailableEntities` SHALL hold the sorted IDs of entities in state `unavailable` and `recentErrors` the Core log lines containing `ERROR` or `WARNING`, oldest first. `--limit <n>` (default 25) SHALL keep the first `n` IDs and the last `n` lines. When HA refuses the Core log, `recentErrors` SHALL be omitted and `logs` named in `unavailable`.

#### Scenario: Non-admin token
- **GIVEN** the token is not an admin's and HA refuses the Core log
- **WHEN** the user runs `hactl overview`
- **THEN** it succeeds without `recentErrors` and `unavailable` includes `"logs"`

#### Scenario: Bounded lists
- **GIVEN** 40 entities are `unavailable`
- **WHEN** the user runs `hactl overview --limit 10`
- **THEN** `unavailableEntities` holds the first 10 of their sorted IDs
