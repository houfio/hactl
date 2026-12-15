# Registry documents

## MODIFIED Requirements

### Requirement: Registry files describe the whole record
Registry files SHALL use the complete managed document rules of `apply`, including required fields and defaults. An entity file holding `entityId` SHALL fail with `config_error` before contacting HA, hinting to rename the entity in HA or with `hactl apply entity` and then pull.

#### Scenario: Remove a line to clear a field
- **GIVEN** locked `entities/light.kitchen.yaml` holds `name: Ceiling` and matches HA
- **WHEN** the user deletes the `name` line and pushes
- **THEN** the entity's name in HA is cleared, so it shows its default name

#### Scenario: Pulled files push back unchanged
- **GIVEN** an area, floor, label, device and entity were just pulled
- **WHEN** the user pushes without edits
- **THEN** nothing is written

#### Scenario: Rename in a workspace file
- **WHEN** `entities/light.lamp.yaml` holds `entityId: light.reading_lamp` and the user pushes
- **THEN** push fails with `config_error` naming the file and hinting to rename in HA and pull, without contacting HA
