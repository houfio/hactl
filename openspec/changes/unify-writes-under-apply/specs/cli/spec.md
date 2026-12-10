## MODIFIED Requirements

### Requirement: Read-only and local-only commands
`get`, `overview`, `search`, `related`, `logs`, `history`, `logbook`, `traces`, `watch`, `template`, `check`, `diagnose`, `snapshot` and `diff` SHALL only read the instance; `sync journal` SHALL only read local state. `ctx`, `upgrade`, `sync enroll|adopt|plan|pull` and `snapshot --out` SHALL change only this machine. Every `--dry-run` SHALL only read.

#### Scenario: Dry-run never writes
- **WHEN** a mutating command is run with `--dry-run`
- **THEN** it changes nothing on the instance

### Requirement: Commands that can change the instance
`call`, `restart`, `apply` and `sync apply` can change HA. Root help SHALL state this classification and that `call` also runs services that only return data.

#### Scenario: Root help classifies commands
- **WHEN** the user runs `hactl --help`
- **THEN** it names every read-only command, the writers that only change this machine and every command that can change the instance
