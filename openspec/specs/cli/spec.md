# cli Specification

## Purpose

Defines the cross-cutting contract every hactl command follows: output formats, failure output and exit status, stable error codes, validation before connecting, count-flag syntax, group help, command effects and self-describing help.

## Requirements

### Requirement: Output formats
Command results SHALL be JSON on standard output except `logs` (plain lines), `watch` (one JSON object per line, NDJSON) and `template` (a string result as text, other results as JSON). `--help` and `--version` SHALL print text. Root help SHALL identify the `watch` stream as NDJSON and note that emitted lines can remain on standard output on failure.

#### Scenario: JSON result
- **WHEN** a read command succeeds
- **THEN** it prints one JSON document on standard output

### Requirement: Failure output and exit status
Failures SHALL exit with status 251 for an unknown command, 252 for bad flags or arguments, and 1 otherwise. Standard error SHALL begin with a stable code and message, optionally followed by a `hint:` line. Standard output SHALL be empty except lines already printed by `logs --follow` or `watch`, including `watch --until` unmet at `--timeout` expiry. `diff --exit-code` status 2 is not a failure.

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

### Requirement: Stable error codes
Expected failures SHALL use stable codes: `usage_error`, `config_error`, `context_not_found`, `no_context`, `token_missing`, `keychain_unavailable`, `unreachable`, `timeout`, `unauthorized`, `ha_error`, `ssh_not_configured`, `ssh_failed`, `install_mismatch`, `container_not_running`, `config_dir_missing`, `config_invalid`, `not_found`, `not_a_binary`, `upgrade_not_writable`, `download_failed` and `conflict`. Unexpected failures SHALL use `internal_error`.

#### Scenario: Unexpected command exception
- **WHEN** a running command throws an error with no assigned CLI code
- **THEN** standard error starts with `internal_error`

### Requirement: Validation before connecting
Malformed arguments, flags and flag combinations SHALL fail with `usage_error` before opening any connection or SSH session.

#### Scenario: Bad flag combination
- **WHEN** a command is run with mutually exclusive flags
- **THEN** it fails with `usage_error` and opens no connection or SSH session

### Requirement: Count flags
The positive count flags (`--limit`, `--lines` and `watch --count`) SHALL accept only decimal digits forming an integer from 1 through `Number.MAX_SAFE_INTEGER`; anything else SHALL fail with `usage_error` before connecting.

#### Scenario: Invalid count
- **WHEN** a count flag is given `0`, a negative number or non-digit text
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Command groups show help
`hactl <group>` without a subcommand SHALL print that group's help, listing its subcommands, and change nothing.

#### Scenario: ctx alone
- **WHEN** the user runs `hactl ctx`
- **THEN** it prints the `ctx` help listing every subcommand, and exits with code 0

### Requirement: Read-only and local-only commands
`get`, `overview`, `search`, `related`, `logs`, `history`, `logbook`, `traces`, `watch`, `template`, `check`, `diagnose`, `snapshot` and `diff` SHALL only read the instance; `sync journal` SHALL only read local state. `ctx`, `upgrade`, `sync enroll|adopt|plan|pull`, `snapshot --out` and `components pull --out` SHALL change only this machine. Every `--dry-run` SHALL only read.

#### Scenario: Dry-run never writes
- **WHEN** a mutating command is run with `--dry-run`
- **THEN** it changes nothing on the instance

### Requirement: Commands that can change the instance
`call`, `restart`, `apply`, `rollback`, `integration` writes, `registry` writes, `components push` and `sync apply` can change HA. `query` SHALL invoke only services HA marks as requiring a response, relying on the integration's claim. Root help SHALL state this classification.

#### Scenario: Root help classifies commands
- **WHEN** the user runs `hactl --help`
- **THEN** it names every read-only command, the writers that only change this machine, every command that can change the instance, and explains the metadata-based limit on `query`

### Requirement: Self-describing help
Every command and group `--help` SHALL document its arguments, flags with defaults, output shape, effects, failure modes, prerequisites (admin token, Supervisor, SSH), retention and redaction limits, and how its IDs connect to other commands.

#### Scenario: Command help
- **WHEN** the user runs `hactl call --help`
- **THEN** it documents the service argument, every flag, the output shape and that it can change the instance
