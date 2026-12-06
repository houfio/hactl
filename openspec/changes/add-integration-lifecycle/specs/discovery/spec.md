# Spec Delta

## MODIFIED Requirements

### Requirement: Cross-resource search
`hactl search <query>` SHALL find entities, devices, areas, floors, labels, services and integrations. All tokens split on whitespace SHALL match case-insensitive substrings in IDs, names, areas, descriptions, area/floor aliases or indexed integration setting-reference entity IDs. Results SHALL be `{ type, id, name, state, area, score }` objects (omit absent fields), sorted by descending score then ascending ID. Blank queries SHALL fail with `usage_error` before connecting.

#### Scenario: Multi-token search
- **GIVEN** entity `light.kitchen_ceiling` named `Ceiling` in area `kitchen`
- **WHEN** the user runs `hactl search "kitchen ceiling"`
- **THEN** `light.kitchen_ceiling` appears near the top of the result array with `type: "entity"`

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
`hactl related <kind> <id>` SHALL use HA's `search/related` WebSocket API and return a JSON object mapping non-empty kinds to sorted IDs. Kinds are `entity`, `device`, `area`, `floor`, `label`, `integration`, `automation`, `script` and `scene`. Integrations take config-entry IDs; the last three take same-domain entity IDs. Unsupported kinds or wrong domains SHALL fail with `usage_error` before connecting; unknown IDs SHALL fail with `not_found`.

#### Scenario: Entity relationships
- **GIVEN** `light.kitchen` belongs to device `8f3c`, area `kitchen`, and is referenced by `automation.evening_lights`
- **WHEN** the user runs `hactl related entity light.kitchen`
- **THEN** it prints `device: ["8f3c"]`, `area: ["kitchen"]`, and `automation: ["automation.evening_lights"]`

#### Scenario: Unsupported kind
- **WHEN** the user runs `hactl related widget foo`
- **THEN** it fails with `usage_error` and opens no connection

## ADDED Requirements

### Requirement: Discover entity references in integration settings
Using HA Core reference data, `related integration <entry-id>` SHALL return `settingReferencedEntities` separately from owned entities. `related entity <entity-id>` SHALL identify config entries referencing that entity in `integrationSettingReferences`. Integration search SHALL match entry IDs, titles, domains and indexed setting-reference entity IDs. Reads SHALL use no SSH and emit only redacted identifiers and metadata, never settings or options.

#### Scenario: Reference without ownership
- **GIVEN** one config entry owns an entity and another refers to it in settings
- **WHEN** the user inspects the entity with `related` or searches for its exact ID with `--type integration`
- **THEN** the settings reference is discoverable without presenting the referring integration as the entity owner

### Requirement: Report unavailable settings references
If the index is unsupported or refused, `search --type integration` SHALL raise the corresponding API error; unfiltered search SHALL still support existing kinds. Related output SHALL list `integrationSettings` under `unavailable` if an entity or integration reference read fails, preserving other relationships. Help SHALL document the integration type, relationship directions, output and availability limits.

#### Scenario: Older HA has no reference index
- **WHEN** HA cannot provide config-entry setting references
- **THEN** an explicit integration lookup reports that evidence as unavailable, not as zero references.
