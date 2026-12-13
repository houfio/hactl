## MODIFIED Requirements

### Requirement: Dry-run preview
With `--dry-run`, `hactl apply` SHALL NOT write and SHALL print `{ operation, kind, id, hash, diff, issues, errors }`: `operation` is `create`, `update`, `delete` or `noop`, `hash` is the live hash (omitted when the item is absent), `diff` lists changed paths with `live` and `local` values (`added`, `changed` and `removed` files for a component), `issues` lists unknown references, and `errors` lists the problems Home Assistant reports for an automation or script (omitted for other kinds).

#### Scenario: Preview an update
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.yaml --dry-run`
- **THEN** it prints `operation: "update"`, the live `hash`, the `diff`, `issues` and `errors`, and HA is unchanged

#### Scenario: Preview an invalid automation
- **GIVEN** `auto.yaml` puts `alias` inside a `repeat` block instead of beside it
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.yaml --dry-run`
- **THEN** `errors` holds one entry whose `path` points into that `repeat` block and whose `message` is HA's, and HA is unchanged

## ADDED Requirements

### Requirement: Config validation
Apply SHALL have Home Assistant validate the triggers, conditions and actions (a script's sequence) of an automation or script it plans to write, without writing. Its dry run SHALL list the problems as `errors`, each `{ path, message }`: `path` in the file's own keys and path syntax, `message` HA's text. A non-dry apply with problems SHALL fail with `config_invalid` naming the first problem and their count, and SHALL NOT write; no flag overrides it.

#### Scenario: Invalid action
- **GIVEN** `auto.yaml` puts `alias` inside a `repeat` block
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.yaml`
- **THEN** it fails with `config_invalid` naming the path and HA's message, and HA is unchanged

#### Scenario: Valid script
- **WHEN** the user applies a script whose sequence HA accepts
- **THEN** the dry run shows `errors: []` and the write proceeds as before

#### Scenario: Singular automation keys
- **WHEN** the user applies an automation written with `trigger`, `condition` and `action`
- **THEN** those blocks are validated, and error paths start with the singular key as written
