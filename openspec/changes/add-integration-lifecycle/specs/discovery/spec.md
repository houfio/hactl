# Spec Delta

## MODIFIED Requirements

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
`hactl search` SHALL accept repeatable `--type <entity|device|area|floor|label|service|integration>` to narrow searched resource kinds, `--limit <n>` (default 20, decimal digits only, from 1 to `Number.MAX_SAFE_INTEGER` inclusive) to cap results, and `--all` to include every registry-only entity (matching `get entities --all`) and disabled devices. Invalid `--type` or `--limit` values SHALL fail with `usage_error` without opening a connection.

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
