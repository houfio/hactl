## MODIFIED Requirements

### Requirement: Push preview
`hactl sync push --dry-run` SHALL print a JSON array of `{ kind, id, operation, diff, issues, errors }`, as `hactl apply --dry-run` reports them, for every planned operation that is not a no-op, adding `conflict: true` to each operation push would refuse, and SHALL NOT change HA, the workspace or the lock.

#### Scenario: Review before pushing
- **WHEN** the user runs `hactl sync push --dry-run` after editing one automation
- **THEN** it prints one `update` with its diff and changes nothing

#### Scenario: Preview a conflict
- **GIVEN** a locked automation was edited locally and in the HA UI
- **WHEN** the user runs `hactl sync push --dry-run`
- **THEN** its `update` has `conflict: true` and nothing changes

#### Scenario: Preview an invalid automation
- **GIVEN** a changed automation file puts `alias` inside a `repeat` block
- **WHEN** the user runs `hactl sync push --dry-run`
- **THEN** its operation lists the problem in `errors` as `hactl apply --dry-run` does, and nothing changes

### Requirement: Push checks before writing
Before its first write, push SHALL parse every file and run every check `apply` runs before writing (config validation, references, YAML-defined collisions, dashboard paths, component removal blocked by an integration entry). References to the entity IDs of helpers and scripts the same push creates SHALL count as known. Any failure SHALL stop push before writing anything. `--allow-unknown-refs` SHALL be passed to every operation.

#### Scenario: Automation uses a new helper
- **GIVEN** the workspace adds `helpers/input_boolean.guest_mode.yaml` and an automation referencing `input_boolean.guest_mode`
- **WHEN** the user pushes
- **THEN** the reference check passes, the helper is created before the automation, and both are verified

#### Scenario: Unknown reference
- **WHEN** one of three changed automations references `light.nonexistent`
- **THEN** push fails with `not_found` naming it and writes nothing

#### Scenario: Invalid automation
- **GIVEN** the workspace changes two helpers and an automation that HA's validator rejects
- **WHEN** the user pushes
- **THEN** push fails with `config_invalid` naming the automation's first problem, writes nothing and leaves the lock unchanged
