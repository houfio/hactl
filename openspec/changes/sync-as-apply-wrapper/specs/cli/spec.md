## ADDED Requirements

### Requirement: Command effects
`get`, `overview`, `search`, `related`, `logs`, `history`, `logbook`, `traces`, `watch`, `template` and `check` SHALL only read the instance. `ctx`, `upgrade` and `sync pull` SHALL change only this machine. `call`, `restart`, `apply` and `sync push` can change HA, and every `--dry-run` SHALL only read. Root help SHALL state this classification and that `call` also runs services that only return data.

#### Scenario: Dry-run never writes
- **WHEN** a mutating command is run with `--dry-run`
- **THEN** it changes nothing on the instance

#### Scenario: Root help classifies commands
- **WHEN** the user runs `hactl --help`
- **THEN** it names every read-only command, the writers that only change this machine and every command that can change the instance

### Requirement: Input validation
Malformed arguments, flags and flag combinations SHALL fail with `usage_error` before opening any connection or SSH session. The count flags (`--limit`, `--lines` and `watch --count`) SHALL accept only decimal digits forming an integer from 1 through `Number.MAX_SAFE_INTEGER`.

#### Scenario: Bad flag combination
- **WHEN** a command is run with mutually exclusive flags
- **THEN** it fails with `usage_error` and opens no connection or SSH session

#### Scenario: Invalid count
- **WHEN** a count flag is given `0`, a negative number or non-digit text
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Help
Every command and group `--help` SHALL document its arguments, flags with defaults, output shape, effects, failure modes, prerequisites (admin token, Supervisor, SSH) and how its IDs connect to other commands. `hactl <group>` without a subcommand SHALL print that group's help and change nothing.

#### Scenario: Command help
- **WHEN** the user runs `hactl call --help`
- **THEN** it documents the service argument, every flag, the output shape and that it can change the instance

#### Scenario: ctx alone
- **WHEN** the user runs `hactl ctx`
- **THEN** it prints the `ctx` help listing every subcommand, and exits with code 0

## REMOVED Requirements

### Requirement: Read-only and local-only commands
**Reason**: Merged into "Command effects".
**Migration**: None.

### Requirement: Commands that can change the instance
**Reason**: Merged into "Command effects".
**Migration**: None.

### Requirement: Validation before connecting
**Reason**: Merged into "Input validation".
**Migration**: None.

### Requirement: Count flags
**Reason**: Merged into "Input validation".
**Migration**: None.

### Requirement: Self-describing help
**Reason**: Merged into "Help".
**Migration**: None.

### Requirement: Command groups show help
**Reason**: Merged into "Help".
**Migration**: None.
