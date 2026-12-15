# Sync navigation

## MODIFIED Requirements

### Requirement: Command effects
`get`, `overview`, `search`, `related`, `logs`, `history`, `logbook`, `traces`, `watch`, `template`, `check` and `sync status` SHALL only read the instance. `ctx`, `upgrade`, `sync pull` and `sync forget` SHALL change only this machine. `call`, `restart`, `apply` and `sync push` can change HA, and every `--dry-run` SHALL only read. Root help SHALL state this classification and that `call` also runs services that only return data.

#### Scenario: Dry-run never writes
- **WHEN** a mutating command is run with `--dry-run`
- **THEN** it changes nothing on the instance or in the workspace

#### Scenario: Root help classifies commands
- **WHEN** running `hactl --help`
- **THEN** it names every read-only command, the writers that only change this machine and every command that can change the instance

## ADDED Requirements

### Requirement: Sync decisions and recovery
Offline sync help SHALL distinguish observed drift from planned actions, show previews before mutations and explain ownership, force limits and interrupted-operation recovery. Conflict hints SHALL identify the item and safe next step, distinguishing remote changes, divergent edits, takeover and stale plans. Help SHALL NOT imply that previews reserve resources or that forced pushes affect only one file.

#### Scenario: Review a takeover
- **WHEN** a push would overwrite a different unlocked item
- **THEN** the diagnostic identifies an untracked live ID, points to status and `sync push --dry-run`, and warns that force covers the entire batch

#### Scenario: Forget safely
- **WHEN** running `hactl sync forget --help` without configuration
- **THEN** it shows the preview first, explains offline removal of the path and entry, warns that formatting, comments and ignored component files can be lost, and recommends moving wanted files outside managed folders first

#### Scenario: Compare before pulling
- **WHEN** reading sync help
- **THEN** it explains that status compares files and lock entries rather than discovering HA, and directs users to `sync pull --dry-run` for local effects including skipped edits
