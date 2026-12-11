# git-sync Specification

## Purpose

Lets agents and people keep Home Assistant configuration in a Git workspace: `hactl sync pull` and `hactl sync push` run `get` and `apply` over its files, with a committed lock file recording which items it manages.

## Requirements

### Requirement: Workspace layout
The current directory SHALL be the workspace; sync does not search parents. Items SHALL live at `automations/<id>.yaml`, `scripts/<id>.yaml`, `scenes/<id>.yaml`, `helpers/<domain>.<id>.yaml`, `dashboards/<url-path>.yaml` and `custom_components/<domain>/`, each file holding exactly what `hactl apply --file` accepts for its kind. Other files in those folders, symlinks and invalid IDs SHALL fail with `config_error` before contacting HA.

#### Scenario: Wrong extension
- **WHEN** the workspace holds `automations/evening.json`
- **THEN** sync fails with `config_error` naming the file, without contacting HA

#### Scenario: Unrelated files
- **WHEN** the workspace also holds `README.md` and `.git/`
- **THEN** sync ignores them

### Requirement: Lock file
`hactl-lock.json` in the workspace SHALL map the kinds `automation`, `script`, `scene`, `helper`, `dashboard` and `component` to sorted arrays of managed IDs; a missing file means nothing is managed. Unknown kinds, duplicates or invalid JSON SHALL fail with `config_error`. hactl SHALL rewrite it after pulls and verified push operations; removing an ID by hand stops managing it without changing HA.

#### Scenario: Stop managing an automation
- **GIVEN** `evening_lights` is in the lock and its file exists
- **WHEN** the user removes it from the lock and deletes its file
- **THEN** `hactl sync push` neither changes nor deletes `evening_lights` in HA

### Requirement: Pull one item
`hactl sync pull <kind> <id>` SHALL write the live item in its file form to its workspace path, replacing an existing file (for a component, mirroring the live tree), and add the ID to the lock. It SHALL NOT change HA or invoke Git. An item `hactl get` cannot read in file form, such as a YAML-defined automation, SHALL fail as `get` does and write nothing.

#### Scenario: Start managing a UI automation
- **GIVEN** automation `evening_lights` was created in the HA UI
- **WHEN** the user runs `hactl sync pull automation evening_lights`
- **THEN** `automations/evening_lights.yaml` holds its config and the lock lists `evening_lights`

### Requirement: Pull everything managed
`hactl sync pull` without arguments SHALL refresh every locked ID from HA. A locked ID HA no longer has SHALL have its file removed and its lock entry dropped. Files not in the lock SHALL be left untouched.

#### Scenario: Edited in the UI
- **GIVEN** a locked script was changed in the HA UI
- **WHEN** the user runs `hactl sync pull`
- **THEN** its file holds HA's version and `git diff` shows the change

#### Scenario: Deleted in the UI
- **GIVEN** a locked helper was deleted in HA
- **WHEN** the user runs `hactl sync pull`
- **THEN** its file and lock entry are removed

### Requirement: Push operations
`hactl sync push` SHALL plan one `hactl apply` per item: a file whose ID is locked is an update or no-op, a file whose ID is not locked is a create (an update when HA already has that ID, which push then takes over), and a locked ID without a file is a delete. IDs neither locked nor present as files SHALL never be read or changed.

#### Scenario: New file
- **WHEN** the workspace gains `scripts/wake_up.yaml` and the user pushes
- **THEN** the script is created and `wake_up` is added to the lock

#### Scenario: Prune
- **GIVEN** `evening_lights` is locked
- **WHEN** the user deletes `automations/evening_lights.yaml` and pushes
- **THEN** the automation is deleted in HA and removed from the lock

#### Scenario: Unmanaged item
- **GIVEN** HA has automation `kitchen_motion`, which is neither locked nor a file
- **WHEN** the user pushes
- **THEN** `kitchen_motion` is not changed or deleted

### Requirement: Push preview
`hactl sync push --dry-run` SHALL print a JSON array of `{ kind, id, operation, diff, issues }`, as `hactl apply --dry-run` reports them, for every planned operation that is not a no-op, and SHALL NOT change HA, the workspace or the lock.

#### Scenario: Review before pushing
- **WHEN** the user runs `hactl sync push --dry-run` after editing one automation
- **THEN** it prints one `update` with its diff and changes nothing

### Requirement: Push checks before writing
Before its first write, push SHALL parse every file and run every check `apply` runs before writing (references, YAML-defined collisions, dashboard paths, component removal blocked by an integration entry). References to the entity IDs of helpers and scripts the same push creates SHALL count as known. Any failure SHALL stop push before writing anything. `--allow-unknown-refs` SHALL be passed to every operation.

#### Scenario: Automation uses a new helper
- **GIVEN** the workspace adds `helpers/input_boolean.guest_mode.yaml` and an automation referencing `input_boolean.guest_mode`
- **WHEN** the user pushes
- **THEN** the reference check passes, the helper is created before the automation, and both are verified

#### Scenario: Unknown reference
- **WHEN** one of three changed automations references `light.nonexistent`
- **THEN** push fails with `not_found` naming it and writes nothing

### Requirement: Push order and progress
Push SHALL create and update helpers, then scripts, scenes, automations, dashboards and components, then delete in the reverse order. Each operation SHALL be a verified `apply`, and the lock SHALL be rewritten after each verified operation. Push SHALL stop at the first failure, naming the failed item and the number of completed operations; later operations are not attempted.

#### Scenario: Failure halfway
- **GIVEN** a push with three creates whose second is refused by HA
- **WHEN** the user pushes
- **THEN** the first item is created and locked, push fails naming the second, and the third is not attempted

### Requirement: Push result
On success push SHALL print `{ operations, restartRequired }`: `operations` lists `{ kind, id, operation }` for every write in order, omitting no-ops, and `restartRequired` is `true` when a component changed. Push SHALL NOT reload, check the configuration or restart HA.

#### Scenario: Component updated
- **WHEN** a push updates a custom component
- **THEN** the result has `restartRequired: true` and HA is not restarted

### Requirement: Workspace is the source of truth
Sync SHALL keep no state outside the workspace and never invoke Git. Push SHALL overwrite changes made in HA since the last pull without detecting them. `hactl sync --help` SHALL say so, recommend `sync pull` with `git diff` and `sync push --dry-run` before pushing, and recommend a `.hactl.json` in the workspace to select the target context.

#### Scenario: UI edit not pulled
- **GIVEN** a locked automation was edited in the HA UI after the last pull
- **WHEN** the user pushes without pulling
- **THEN** HA's edit is replaced by the workspace file

### Requirement: Pulled YAML is unambiguous
Every YAML file `sync pull` writes SHALL quote each string scalar, value or key, that a YAML 1.1 or YAML 1.2 parser would resolve to anything other than that string, such as a number, boolean, null or date. Parsing the file with either version SHALL give the live item's file form.

#### Scenario: Sexagesimal-looking string
- **GIVEN** a live automation has `offset: "0:00:00"`
- **WHEN** the user runs `hactl sync pull automation <id>`
- **THEN** the file holds `offset: "0:00:00"`, which a YAML 1.1 parser reads as a string

#### Scenario: YAML 1.1 boolean word
- **GIVEN** a live automation compares a state to the string `on`
- **WHEN** the user pulls it
- **THEN** the file holds `"on"` quoted

#### Scenario: YAML 1.2-only number form
- **GIVEN** a live helper holds the string `0o12`
- **WHEN** the user pulls it
- **THEN** the file holds `"0o12"` quoted

#### Scenario: Unambiguous values stay plain
- **GIVEN** a live script holds the string `kitchen`, the number `12` and the boolean `true`
- **WHEN** the user pulls it
- **THEN** they are written as `kitchen`, `12` and `true` without quotes
