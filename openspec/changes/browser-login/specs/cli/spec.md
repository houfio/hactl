# Spec Delta

## MODIFIED Requirements

### Requirement: Command effects
`get`, `overview`, `search`, `related`, `logs`, `history`, `logbook`, `traces`, `watch`, `template`, `check` and `sync status` SHALL only read HA. `context` except login/logout, `upgrade`, `sync pull` and `sync forget` change only local state. `call`, `restart`, `apply`, `delete` and `sync push` can change HA. Dry runs SHALL only read. Root help SHALL classify effects and note `call` includes data-only services. Session management follows Authentication effects.

#### Scenario: Dry-run never writes
- **WHEN** a mutating command is run with `--dry-run`
- **THEN** it changes nothing on the instance or in the workspace

#### Scenario: Root help classifies commands
- **WHEN** running `hactl --help`
- **THEN** it names every read-only command, the writers that only change this machine and every command that can change the instance

## ADDED Requirements

### Requirement: Authentication effects
Login and logout SHALL manage credentials and HA sessions, not HA resources. Session renewal is authentication, permitted for reads and previews without granting write access. Root and context help SHALL show browser login first, manual and headless alternatives, and distinguish logout from local profile deletion.

#### Scenario: Interactive setup
- **WHEN** reading root help
- **THEN** the setup uses `context login` after `context set` without requiring a manually created token

#### Scenario: Manual setup
- **WHEN** reading `hactl context login --help`
- **THEN** it explains browser and keychain prerequisites, the value-less `--token` switch, verification before replacement, environment precedence and recovery after failed login
