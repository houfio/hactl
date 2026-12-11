## MODIFIED Requirements

### Requirement: Lock file
`hactl-lock.json` in the workspace SHALL map the kinds `automation`, `script`, `scene`, `helper`, `dashboard` and `component` to objects from each managed ID to its lock hash: the SHA-256 of the item's canonical file form (for a component, its sorted file manifest) as last pulled or verified by push. A missing file means nothing is managed; an invalid lock SHALL fail with `config_error`. hactl SHALL rewrite it after pulls and verified push operations; removing an ID by hand stops managing it.

#### Scenario: Stop managing an automation
- **GIVEN** `evening_lights` is in the lock and its file exists
- **WHEN** the user removes it from the lock and deletes its file
- **THEN** `hactl sync push` neither changes nor deletes `evening_lights` in HA

#### Scenario: Old ID-list lock
- **GIVEN** `hactl-lock.json` maps `automation` to an array of IDs
- **WHEN** the user runs any sync command
- **THEN** it fails with `config_error` naming the lock, without contacting HA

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

### Requirement: Push preview
`hactl sync push --dry-run` SHALL print a JSON array of `{ kind, id, operation, diff, issues }`, as `hactl apply --dry-run` reports them, for every planned operation that is not a no-op, adding `conflict: true` to each operation push would refuse, and SHALL NOT change HA, the workspace or the lock.

#### Scenario: Review before pushing
- **WHEN** the user runs `hactl sync push --dry-run` after editing one automation
- **THEN** it prints one `update` with its diff and changes nothing

#### Scenario: Preview a conflict
- **GIVEN** a locked automation was edited locally and in the HA UI
- **WHEN** the user runs `hactl sync push --dry-run`
- **THEN** its `update` has `conflict: true` and nothing changes

## ADDED Requirements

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

### Requirement: Sync help
`hactl sync --help` SHALL explain the lock hashes, when push and pull report `conflict` or skip a file, how to resolve it with `sync pull`, `git diff` or `--force`, recommend `sync push --dry-run` before pushing, and recommend a committed `.hactl.json` in the workspace to select the target context.

#### Scenario: Help explains conflicts
- **WHEN** the user runs `hactl sync --help`
- **THEN** it describes the lock hashes, `conflict`, `--force` and the committed `.hactl.json`

## REMOVED Requirements

### Requirement: Workspace is the source of truth
**Reason**: Push now refuses to overwrite HA-side edits and pull refuses to replace local edits, using the lock hashes.
**Migration**: Resolve a `conflict` with `hactl sync pull <kind> <id>` and `git diff`, or overwrite with `--force`. Keep a committed `.hactl.json` to select the target context.
