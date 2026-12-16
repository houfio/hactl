# Spec Delta

## MODIFIED Requirements

### Requirement: Workspace layout
The resolved workspace SHALL hold `<id>.yaml` files in `packages`, `floors`, `labels`, `areas`, `automations`, `scripts`, `scenes`, `helpers` (`<domain>.<id>`), `devices`, `entities` and `dashboards` (`<url-path>`), or `custom_components/<domain>/` trees, each holding what `hactl apply` accepts for the kind. Other files in those folders, symlinks and invalid IDs SHALL fail with `config_error` before contacting HA.

#### Scenario: Wrong extension
- **WHEN** the workspace holds `automations/evening.json`
- **THEN** sync fails with `config_error` naming the file, without contacting HA

#### Scenario: Unrelated files
- **WHEN** the workspace also holds `README.md` and `.git/`
- **THEN** sync ignores them

#### Scenario: Invalid entity file name
- **WHEN** the workspace holds `entities/kitchen.yaml`, which is not an entity ID in `<domain>.<id>` form
- **THEN** sync fails with `config_error` naming the file, without contacting HA

### Requirement: Workspace without a lock
The resolved directory without `hactl-lock.json` SHALL NOT count as a workspace: `hactl sync pull` without arguments, and `hactl sync push` when no kind folder holds an item either, SHALL fail with `config_error` and a hint to start one with `hactl sync pull <kind> <id>`, without contacting HA or writing anything. A targeted pull or a push with item files SHALL start the workspace and create the lock.

#### Scenario: Bare pull outside a workspace
- **GIVEN** the resolved directory has no `hactl-lock.json`
- **WHEN** running `hactl sync pull`
- **THEN** it fails with `config_error` and a hint to start a workspace with `hactl sync pull <kind> <id>`, without contacting HA, and no lock is created

#### Scenario: Push outside a workspace
- **GIVEN** the resolved directory has no `hactl-lock.json` and no item files
- **WHEN** running `hactl sync push`
- **THEN** it fails with `config_error` and the same hint, without contacting HA

### Requirement: Sync help
`hactl sync --help` SHALL explain lock hashes, push and pull conflicts or skips, recovery with `sync pull`, `git diff` or `--force`, and recommend `sync push --dry-run` and a committed project `.hactl.json` for context and optional workspace selection. Sync and context help SHALL explain both project settings without relying on external documentation.

#### Scenario: Help explains conflicts
- **WHEN** running `hactl sync --help`
- **THEN** it describes the lock hashes, `conflict`, `--force` and the committed `.hactl.json`

#### Scenario: Discover setup from help
- **WHEN** reading sync, context and project selection help offline
- **THEN** users can find a `{"workspace":"ha"}` example, nearest-file precedence, safe relative paths, omission versus `.`, first pull and preview, workspace-relative results, lock location and how to change context without replacing the workspace

## ADDED Requirements

### Requirement: Project workspace selection
All sync commands SHALL resolve `workspace` from the nearest `.hactl.json` at or above the caller, relative to that file's directory. Without that key use the caller's directory. Never merge projects, search for locks, or change context discovery or explicit command input paths. `HACTL_CONTEXT` overrides context only. A project file read for sync SHALL be validated even under that override.

#### Scenario: One project, multiple working directories
- **GIVEN** `/repo/.hactl.json` contains `{"workspace":"ha"}` and no nearer project file exists
- **WHEN** running pull, push, status or forget from `/repo`, `/repo/tools` or `/repo/ha`
- **THEN** each uses `/repo/ha` including its lock, writer guard, component trees, packages and `energy.yaml`; pull and forget report paths like `scripts/evening.yaml` relative to that workspace

#### Scenario: Explicit dot versus omission
- **GIVEN** `/repo/.hactl.json` specifies `workspace` as `.` and the caller is `/repo/tools`
- **WHEN** running sync
- **THEN** the root is `/repo`; removing the key or adding `/repo/tools/.hactl.json` containing `{}` selects `/repo/tools` instead

#### Scenario: Environment selects a different context
- **GIVEN** a valid environment override and a project specifying both settings
- **WHEN** running sync status
- **THEN** compare the project's workspace against the environment-selected context; invalid project settings instead fail locally with `config_error`

#### Scenario: No implicit working directory change
- **WHEN** running `apply`, `flow submit` or another command with an explicit relative input path in a configured project
- **THEN** resolve it from the caller, even when the sync directory does not exist

#### Scenario: Switch without transferring ownership
- **GIVEN** a project switches from a populated workspace to an empty directory
- **WHEN** running `sync push --force`
- **THEN** fail as outside a workspace, without planning deletions from the old lock or modifying the old workspace

### Requirement: Workspace path safety and initialization
`workspace` SHALL be `.` or a nonblank relative directory path beneath the project. Reject absolute, drive-qualified, home-relative and parent-traversing paths. Sync SHALL reject symlinks and non-directories in the configured path before HA access or writes. Fail with `config_error` naming the problematic setting or path, never fall back, even with `--force`. Only a targeted pull may initialize a missing root.

#### Scenario: Safe nested path
- **GIVEN** `workspace` is `./config/ha` and the directory is absent
- **WHEN** previewing a targeted pull of an available item, then executing it
- **THEN** preview reports `create` without creating directories, guard or lock; execution creates the missing directories, item and v1 lock under the configured root

#### Scenario: Missing directory for other operations
- **WHEN** running bare pull, push, status or forget, including previews, with a missing configured directory
- **THEN** fail locally with `config_error` and targeted pull guidance, creating nothing

#### Scenario: Reject redirects
- **WHEN** the path is empty, `/tmp/ha`, `C:\ha`, `~/ha`, `tools/../ha`, or traverses a symlink or regular file
- **THEN** fail before accessing HA or writing files, including on first pull

#### Scenario: Concurrent access from different directories
- **GIVEN** a writer holds the configured workspace guard
- **WHEN** another caller in a sibling directory resolves the same workspace
- **THEN** the second sync fails with `conflict` under the normal writer exclusion rules
