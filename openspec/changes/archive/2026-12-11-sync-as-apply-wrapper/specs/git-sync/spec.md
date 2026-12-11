## ADDED Requirements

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

## REMOVED Requirements

### Requirement: Versioned workspace ownership
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Explicit target enrollment
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Target changes invalidate enrollment
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Supported editor resources and confirmed absence
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Editor creates shall not shadow live YAML IDs
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Adopt and pull explicit resources
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Local exports are recoverable
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Three-way plan
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Review plans without storing raw bodies
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Named sides in plan field changes
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Plan-bound guarded apply
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Dispatch requires a fresh live precondition
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Deletes require prior enrolled ownership
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Recoverable non-atomic apply
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Persist progress before proceeding
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Local journal inspection
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Persistence is not runtime activation
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Sync state
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Workspace dashboard bodies
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Enrolled component tree ownership
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Reconcile components by their manifests
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Preserve restart evidence
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Enrolled helper ownership
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Unbaselined entries
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Adopt over an unbaselined entry
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Lost sync state is documented
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: List changes by element
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Plan summary
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Adopt export path
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Existing entries keep their path
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Manifest layout
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Prune owned IDs removed from the workspace
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Pruning forgets ownership
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Pruned items stand out in review
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Release an owned ID
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Release keeps unapplied local changes
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Enrolled dashboard ownership
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Remove omitted component files
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Prune a whole component
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Component prunes require no integration entry
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Recover component removals
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.

### Requirement: Component deletions in HA are not imported
**Reason**: Sync is now a wrapper around `get` and `apply` with a Git-tracked lock file and no private state.
**Migration**: None; recreate the workspace with `hactl sync pull <kind> <id>`.
