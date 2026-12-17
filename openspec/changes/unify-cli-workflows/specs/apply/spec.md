## MODIFIED Requirements

### Requirement: Reference checks
Before writing an automation, script, scene, dashboard, area, entity or device, apply SHALL check [literal references](../discovery/spec.md#requirement-literal-reference-evidence) against the live instance. An unknown reference SHALL fail with `not_found` naming it, without writing, unless `--allow-unknown-refs` is given.

#### Scenario: Hallucinated entity ID
- **GIVEN** `light.nonexistent` does not exist
- **WHEN** the user applies an automation referencing `light.nonexistent`
- **THEN** it fails with `not_found` naming `light.nonexistent`, and HA is unchanged

#### Scenario: Template skipped
- **WHEN** an automation action uses `entity_id: "{{ trigger.entity_id }}"`
- **THEN** the template is not treated as an unknown entity ID

### Requirement: Integrations
`hactl delete integration <entry-id>` SHALL remove the config entry by ID. The preview's `diff` SHALL list the entities the entry owns, the devices removed because it is their only entry and the devices only unlinked. The result SHALL add HA's `require_restart` boolean as `restartRequired`. The removal cannot be undone and references to its entities stay.

#### Scenario: Preview a removal
- **WHEN** running `hactl delete integration 01ABC --dry-run`
- **THEN** it lists the entities and devices the removal affects, and HA is unchanged

### Requirement: Discovery does not grant ownership
For a known read-only helper, `get --config`, `apply helper`, `delete helper` and `sync pull helper` SHALL fail with `conflict` and point to its actual management route when known. Only storage helper IDs qualify for workspace files and predicted entity references. Invalid workspace IDs SHALL fail `config_error` before writes. The capability table SHALL qualify helper writes as storage only.

#### Scenario: No partial export
- **WHEN** requesting `get helper <id> --config` for an options-backed helper
- **THEN** fail with empty stdout without opening an options flow or acquiring a lock

#### Scenario: No indirect creation
- **WHEN** a workspace includes a config-entry helper file alongside a valid edit
- **THEN** reject the batch without writing either item
