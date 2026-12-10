## MODIFIED Requirements

### Requirement: Failure output and exit status
Failures SHALL exit with status 251 for an unknown command, 252 for bad flags or arguments, and 1 otherwise. Standard error SHALL begin with a stable code and message, optionally followed by a `hint:` line. Standard output SHALL be empty except lines already printed by `logs --follow` or `watch`, including `watch --until` unmet at `--timeout` expiry.

#### Scenario: Failed command
- **WHEN** a command fails because its named resource is missing
- **THEN** it exits with status 1, prints a `not_found` error on standard error, and prints nothing on standard output

#### Scenario: Lost followed log
- **GIVEN** `hactl logs --follow` has printed lines
- **WHEN** the connection is lost
- **THEN** it exits with status 1 and reports `unreachable` on standard error without removing the lines already printed

#### Scenario: Drop after output
- **GIVEN** `hactl watch` has already printed one event line
- **WHEN** HA drops the WebSocket connection
- **THEN** the printed line stays on standard output and `hactl watch` fails with `unreachable` on standard error

### Requirement: Read-only and local-only commands
`get`, `overview`, `search`, `related`, `logs`, `history`, `logbook`, `traces`, `watch`, `template` and `check` SHALL only read the instance; `sync journal` SHALL only read local state. `ctx`, `upgrade` and `sync enroll|adopt|plan|pull` SHALL change only this machine. Every `--dry-run` SHALL only read.

#### Scenario: Dry-run never writes
- **WHEN** a mutating command is run with `--dry-run`
- **THEN** it changes nothing on the instance
