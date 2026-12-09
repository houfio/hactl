# Spec Delta

## ADDED Requirements

### Requirement: Adopt export path
`hactl sync adopt` SHALL write the export at `--path <relative-path>` when given, else at the path from the manifest `layout` template for the kind with `{id}` replaced by the ID, else at the kind's default path. The chosen path SHALL pass the workspace path rules and the kind's file type, and SHALL NOT be in use by another entry or an existing file; otherwise adopt fails without writing.

#### Scenario: Adopt into a folder
- **WHEN** the user runs `hactl sync adopt automation evening_lights --path automations/evening_lights.json`
- **THEN** the body is written there and the manifest entry names that file

#### Scenario: Layout template
- **GIVEN** the manifest layout maps `script` to `scripts/{id}.json`
- **WHEN** the user adopts script `wake_up` without `--path`
- **THEN** the body is written to `scripts/wake_up.json`

#### Scenario: Wrong file type
- **WHEN** the user adopts a dashboard with `--path dashboards/main.json`
- **THEN** adopt fails with `usage_error` and writes nothing

### Requirement: Existing entries keep their path
`--path` and the manifest `layout` SHALL only choose the path of a new entry. `sync adopt --overwrite` and `sync pull` SHALL keep the entry's existing path, and `--path` combined with `--overwrite` SHALL fail with `usage_error` before connecting.

#### Scenario: Overwrite with a path
- **WHEN** the user runs `hactl sync adopt automation evening_lights --overwrite --path automations/evening_lights.json`
- **THEN** it fails with `usage_error`, opens no connection and writes nothing

#### Scenario: Overwrite ignores the layout
- **GIVEN** the manifest layout maps `automation` to `automations/{id}.json` and an unbaselined entry names `automation-evening_lights.json`
- **WHEN** the user runs `hactl sync adopt automation evening_lights --overwrite`
- **THEN** HA's body is written to `automation-evening_lights.json` and the entry keeps that path

### Requirement: Manifest layout
`hactl-sync.json` MAY contain a `layout` object mapping sync kinds to relative path templates, each containing `{id}` exactly once. Unknown kinds, templates without `{id}` and templates that cannot yield a valid workspace path SHALL fail planning and every sync command that reads the workspace. Adopt and pull SHALL preserve `layout` when rewriting the manifest.

#### Scenario: Template without placeholder
- **WHEN** the layout maps `automation` to `automations/all.json`
- **THEN** sync fails with `config_error` naming the template, without contacting HA

#### Scenario: Pull keeps the layout
- **GIVEN** a manifest with a layout
- **WHEN** the user pulls HA-only drift for an owned entry
- **THEN** the rewritten manifest still contains the same layout
