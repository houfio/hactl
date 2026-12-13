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
`hactl-lock.json` in the workspace SHALL map the kinds `automation`, `script`, `scene`, `helper`, `dashboard` and `component` to objects from each managed ID to its lock hash: the SHA-256 of the item's canonical file form (for a component, its sorted file manifest) as last pulled or verified by push. An invalid lock SHALL fail with `config_error`. hactl SHALL rewrite it after pulls and verified push operations; removing an ID by hand stops managing it.

#### Scenario: Stop managing an automation
- **GIVEN** `evening_lights` is in the lock and its file exists
- **WHEN** the user removes it from the lock and deletes its file
- **THEN** `hactl sync push` neither changes nor deletes `evening_lights` in HA

#### Scenario: Old ID-list lock
- **GIVEN** `hactl-lock.json` maps `automation` to an array of IDs
- **WHEN** the user runs any sync command
- **THEN** it fails with `config_error` naming the lock, without contacting HA

### Requirement: Workspace without a lock
A directory without `hactl-lock.json` SHALL NOT count as a workspace: `hactl sync pull` without arguments, and `hactl sync push` when no kind folder holds an item either, SHALL fail with `config_error` and a hint to start one with `hactl sync pull <kind> <id>`, without contacting HA or writing anything. A targeted pull or a push with item files SHALL start the workspace and create the lock.

#### Scenario: Bare pull outside a workspace
- **GIVEN** the current directory has no `hactl-lock.json`
- **WHEN** the user runs `hactl sync pull`
- **THEN** it fails with `config_error` and a hint to start a workspace with `hactl sync pull <kind> <id>`, without contacting HA, and no lock is created

#### Scenario: Push outside a workspace
- **GIVEN** the current directory has no `hactl-lock.json` and no item files
- **WHEN** the user runs `hactl sync push`
- **THEN** it fails with `config_error` and the same hint, without contacting HA

### Requirement: Pull one item
`hactl sync pull <kind> <id>` SHALL write the live item in its file form to its workspace path (for a component, mirroring the live tree) and record its lock hash. It SHALL NOT change HA or invoke Git. An item `hactl get` cannot read in file form, such as a YAML-defined automation, SHALL fail as `get` does and write nothing. An existing file with local edits SHALL fail with `conflict` and stay unchanged unless `--force` is given.

#### Scenario: Start managing a UI automation
- **GIVEN** automation `evening_lights` was created in the HA UI
- **WHEN** the user runs `hactl sync pull automation evening_lights`
- **THEN** `automations/evening_lights.yaml` holds its config and the lock lists `evening_lights` with its hash

#### Scenario: Targeted pull over local edits
- **GIVEN** a locked script's file was edited locally and the script was also changed in the HA UI
- **WHEN** the user runs `hactl sync pull script <id>`
- **THEN** it fails with `conflict` naming the file, and the file and lock are unchanged

#### Scenario: Forced pull
- **GIVEN** the same script and file
- **WHEN** the user runs `hactl sync pull script <id> --force`
- **THEN** the file holds HA's version and the lock records its hash

### Requirement: Pull everything managed
`hactl sync pull` without arguments SHALL refresh every locked ID from HA and print `{ pulled, removed, skipped }`, each a list of `{ kind, id }`. A locked ID HA no longer has SHALL have its file removed and its lock entry dropped. A file with local edits, including one whose item HA no longer has, SHALL be left unchanged with its lock entry and listed in `skipped` unless `--force` is given. Files not in the lock SHALL be left untouched.

#### Scenario: Edited in the UI
- **GIVEN** a locked script was changed in the HA UI and its file has no local edits
- **WHEN** the user runs `hactl sync pull`
- **THEN** its file holds HA's version and `git diff` shows the change

#### Scenario: Deleted in the UI
- **GIVEN** a locked helper was deleted in HA and its file has no local edits
- **WHEN** the user runs `hactl sync pull`
- **THEN** its file and lock entry are removed

#### Scenario: Unpushed local edit
- **GIVEN** a locked helper's file was edited locally and not pushed
- **WHEN** the user runs `hactl sync pull`
- **THEN** the file and its lock entry are unchanged and the helper is listed in `skipped`

### Requirement: Pull leaves matching files untouched
When a workspace file already matches the live item, pull SHALL NOT rewrite it, so its bytes, comments and formatting stay as they are, and SHALL record the live hash in the lock.

#### Scenario: Comment survives a pull
- **GIVEN** `automations/evening_lights.yaml` matches HA and holds a comment
- **WHEN** the user runs `hactl sync pull`
- **THEN** the file is byte-for-byte unchanged

### Requirement: Local edits
A workspace file SHALL count as having local edits when it exists, does not match the live item, and either its ID is not locked or its content no longer matches its lock hash. Content SHALL be compared in file form, so formatting and comments never count as edits.

#### Scenario: Reformatted file
- **GIVEN** a locked file was only re-indented and given comments
- **WHEN** the user runs `hactl sync pull` after the item changed in HA
- **THEN** the file is replaced with HA's version and not skipped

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

### Requirement: Push refuses HA-side edits
Before its first write, push SHALL treat a locked item as a conflict when its operation is not a no-op and HA's item no longer matches its lock hash, including an item HA no longer has that the workspace still holds. Any conflict SHALL fail push with `conflict` naming every conflicting item, writing nothing, unless `--force` is given. A no-op whose live hash differs from the lock SHALL only update the lock.

#### Scenario: UI edit not pulled
- **GIVEN** a locked automation was edited in the HA UI after the last pull, and its file was edited locally
- **WHEN** the user pushes
- **THEN** push fails with `conflict` naming the automation, and HA, the workspace and the lock are unchanged

#### Scenario: Delete after a UI edit
- **GIVEN** a locked script was edited in the HA UI and its file was deleted locally
- **WHEN** the user pushes
- **THEN** push fails with `conflict` and the script still exists

#### Scenario: Deleted in the UI but still in the workspace
- **GIVEN** a locked helper was deleted in HA and its file is unchanged
- **WHEN** the user pushes
- **THEN** push fails with `conflict` instead of re-creating it

#### Scenario: Forced push
- **GIVEN** the automation from "UI edit not pulled"
- **WHEN** the user runs `hactl sync push --force`
- **THEN** HA holds the workspace version and the lock records its hash

#### Scenario: Same edit on both sides
- **GIVEN** a locked script was changed identically in the HA UI and in its file
- **WHEN** the user pushes
- **THEN** nothing is written to HA and the lock records the new hash

#### Scenario: Taking over an unlocked item
- **GIVEN** HA has automation `kitchen_motion`, which is not locked
- **WHEN** the workspace gains `automations/kitchen_motion.yaml` and the user pushes
- **THEN** push updates it without a conflict and locks it with its hash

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

### Requirement: Sync help
`hactl sync --help` SHALL explain the lock hashes, when push and pull report `conflict` or skip a file, how to resolve it with `sync pull`, `git diff` or `--force`, recommend `sync push --dry-run` before pushing, and recommend a committed `.hactl.json` in the workspace to select the target context.

#### Scenario: Help explains conflicts
- **WHEN** the user runs `hactl sync --help`
- **THEN** it describes the lock hashes, `conflict`, `--force` and the committed `.hactl.json`
