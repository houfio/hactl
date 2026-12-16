# Spec Delta

## MODIFIED Requirements

### Requirement: Cross-resource search
`hactl search <query>` SHALL find entities, devices, areas, floors, labels, services and integrations in the active context. Match every word case-insensitively by substring across IDs, names, area IDs and names, entity integrations, descriptions, area/floor aliases and entry titles or domains. Return JSON `[{ type, id, name, state, area, score }]` omitting absent fields, by descending score then ascending ID. Blank queries SHALL fail with `usage_error` offline.

#### Scenario: Multi-token search
- **GIVEN** entity `light.kitchen_ceiling` named `Ceiling` in area `kitchen`
- **WHEN** running `hactl search "kitchen ceiling"`
- **THEN** `light.kitchen_ceiling` appears near the top of the result array with `type: "entity"`

#### Scenario: Config entry by domain
- **GIVEN** a config entry of domain `mqtt` titled `Broker`
- **WHEN** running `hactl search mqtt --type integration`
- **THEN** it prints that entry with `type: "integration"`, its entry ID as `id` and `name: "Broker"`

#### Scenario: Empty query
- **WHEN** running `hactl search "   "`
- **THEN** it fails with `usage_error` and opens no connection
