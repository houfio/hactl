# Spec Delta

## MODIFIED Requirements

### Requirement: Stable error codes
Expected failures SHALL use stable codes: `usage_error`, `config_error`, `context_not_found`, `no_context`, `read_only`, `token_missing`, `keychain_unavailable`, `unreachable`, `timeout`, `unauthorized`, `ha_error`, `ssh_not_configured`, `ssh_failed`, `install_mismatch`, `container_not_running`, `config_dir_missing`, `config_invalid`, `not_found`, `not_a_binary`, `upgrade_not_writable`, `download_failed` and `conflict`. Unexpected failures SHALL use `internal_error`.

#### Scenario: Unexpected command exception
- **WHEN** a running command throws an error with no assigned CLI code
- **THEN** standard error starts with `internal_error`

#### Scenario: Context refuses an operation
- **WHEN** the selected context's mode prevents an operation
- **THEN** the command exits 1 with empty stdout and stderr starting with `read_only` and naming the context
- **AND** the hint directs the user to check `hactl context list` before choosing a writable context

### Requirement: Command effects
`get`, `overview`, `search`, `related`, `logs`, `history`, `logbook`, `traces`, `watch`, `template`, `check`, `flow available` and `sync status` SHALL only read HA. `context`, `upgrade`, `sync pull` and `sync forget` SHALL change only this machine. `call`, `restart`, `apply`, `delete`, `init packages`, other `flow` commands and `sync push` can change HA. Every `--dry-run` SHALL only read. Root help SHALL state this classification and that `call` also runs services that only return data.

#### Scenario: Dry-run never writes
- **WHEN** a mutating command is run with `--dry-run`
- **THEN** it changes nothing on the instance or in the workspace

#### Scenario: Root help classifies commands
- **WHEN** running `hactl --help`
- **THEN** it names every read-only command, the writers that only change this machine and every command that can change the instance

#### Scenario: Understand the scope of protection
- **WHEN** running `hactl context --help`
- **THEN** it explains that read-only mode blocks instance changes through hactl but does not restrict credentials, local profile edits or other contexts
