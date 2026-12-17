# cli Specification

## Purpose

Defines the cross-cutting contract every hactl command follows: output formats, failure output and exit status, stable error codes, validation before connecting, count-flag syntax, group help, command effects and self-describing help.

## Requirements

### Requirement: Output formats
Command results SHALL be JSON on standard output except `get package <id> --source` (original YAML text), `logs` (plain lines), `watch` (one JSON object per line, NDJSON) and `template` (a string result as text, other results as JSON). `--help` and `--version` SHALL print text. Root help SHALL identify the `watch` stream as NDJSON and note that emitted lines can remain on standard output on failure.

#### Scenario: JSON result
- **WHEN** a read command with JSON output succeeds
- **THEN** it prints one JSON document on standard output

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

### Requirement: Stable error codes
Expected failures SHALL use stable codes: `usage_error`, `config_error`, `context_not_found`, `no_context`, `token_missing`, `keychain_unavailable`, `unreachable`, `timeout`, `unauthorized`, `ha_error`, `ssh_not_configured`, `ssh_failed`, `install_mismatch`, `container_not_running`, `config_dir_missing`, `config_invalid`, `not_found`, `not_a_binary`, `upgrade_not_writable`, `download_failed` and `conflict`. Unexpected failures SHALL use `internal_error`.

#### Scenario: Unexpected command exception
- **WHEN** a running command throws an error with no assigned CLI code
- **THEN** standard error starts with `internal_error`

### Requirement: Command effects
`get`, `overview`, `search`, `related`, `logs`, `history`, `logbook`, `traces`, `watch`, `template`, `check` and `sync status` SHALL only read the instance. `context`, `upgrade`, `sync pull` and `sync forget` SHALL change only this machine. `call`, `restart`, `apply`, `delete` and `sync push` can change HA, and every `--dry-run` SHALL only read. Root help SHALL state this classification and that `call` also runs services that only return data.

#### Scenario: Dry-run never writes
- **WHEN** a mutating command is run with `--dry-run`
- **THEN** it changes nothing on the instance or in the workspace

#### Scenario: Root help classifies commands
- **WHEN** running `hactl --help`
- **THEN** it names every read-only command, the writers that only change this machine and every command that can change the instance

### Requirement: Input validation
Malformed arguments, flags and flag combinations SHALL fail with `usage_error` before opening any connection or SSH session. The count flags (`--limit`, `--lines` and `watch --count`) SHALL accept only decimal digits forming an integer from 1 through `Number.MAX_SAFE_INTEGER`. A flag SHALL be accepted at most once unless documented as repeatable. Boolean switches SHALL take no value and only explicitly supported negative forms such as `context set --no-ssh` SHALL be accepted.

#### Scenario: Bad flag combination
- **WHEN** a command is run with mutually exclusive flags
- **THEN** it fails with `usage_error` and opens no connection or SSH session

#### Scenario: Invalid count
- **WHEN** a count flag is given `0`, a negative number or non-digit text
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: Duplicate write input
- **WHEN** an apply invocation includes two `--file` options
- **THEN** it fails with `usage_error` instead of choosing either document

#### Scenario: Explicit switches
- **WHEN** a user supplies `--dry-run=false` or `get entity --no-count`
- **THEN** it fails with `usage_error` rather than interpreting the switch as disabled

### Requirement: Help
Every command and group `--help` SHALL document its arguments, flags with defaults, output shape, effects, failure modes, prerequisites (admin token, Supervisor, SSH) and how its IDs connect to other commands. `hactl <group>` without a subcommand SHALL print that group's help and change nothing.

#### Scenario: Command help
- **WHEN** running `hactl call --help`
- **THEN** it documents the service argument, every flag, the output shape and that it can change the instance

#### Scenario: context alone
- **WHEN** running `hactl context`
- **THEN** it prints the `context` help listing every subcommand, and exits with code 0

### Requirement: Offline navigation
Valid help SHALL print text to stdout and exit 0 without reading tokens or operation inputs, prompting, connecting or making changes. Root help SHALL show setup and group commands by task and effect without expanding child syntax. Group help SHALL name children and show how to reach their help. Normal root help SHALL fit in 48 lines at 80 columns and point to `--help-all` for the complete error reference.

#### Scenario: Start without configuration
- **WHEN** running `hactl --help` without a context
- **THEN** setup through `context verify` appears in the first 24 lines at 80 columns, and the page distinguishes reads, local changes and instance changes without listing every error
- **AND** the page retains output formats, redaction limits, exit statuses and headless selection

#### Scenario: Navigate without a workspace
- **WHEN** running `hactl sync` outside a workspace
- **THEN** it prints the same help as `hactl sync --help`, including how to inspect pull and push separately, without accessing the keychain or HA

#### Scenario: Diagnose a failure offline
- **WHEN** running `hactl --help-all` or `hactl -H`
- **THEN** the extended root page lists every stable error code and its meaning after setup and command groups

### Requirement: Examples before reference
Command help SHALL show purpose, usage and a valid invocation within the first 24 lines at 80 columns, before exhaustive options or field lists. `call`, `apply`, `delete` and `sync push` SHALL show a dry run before a real write.

#### Scenario: Preview before applying
- **WHEN** running `hactl apply --help`
- **THEN** the first example includes the kind, ID, input and `--dry-run`, before the capability table and any live write example

#### Scenario: Restart has no preview
- **WHEN** running `hactl restart --help`
- **THEN** it states before the example that the command restarts the instance and does not support `--dry-run`

#### Scenario: Identify the right automation value
- **WHEN** running `hactl get automation --help`
- **THEN** the page distinguishes the config `id` used by `apply` and `related automation` from the runtime `entity` used by `traces` and `related entity`, including when a config ID is absent

#### Scenario: Stop managing a workspace item
- **WHEN** a user reads `hactl sync --help` or `hactl sync push --help`
- **THEN** the page explains that a retained file can take ownership again, a missing locked file can trigger deletion or refusal, and both the file and lock entry must be outside management before pushing to leave HA untouched for that item
- **AND** push help shows `hactl sync push --dry-run` before any live push example

### Requirement: Resource addressing
Resource commands SHALL use the same singular kind names, without plural aliases. A collection ID selects one item. For automation, script and scene, `id` denotes the editor config ID and `entity` the runtime entity ID. Commands addressing a kind use its `id`; runtime operations such as `traces` use the entity ID. Never infer one ID from the spelling of another.

#### Scenario: Follow a hit
- **WHEN** search returns `kind: automation` and `id: evening`
- **THEN** `get automation evening` addresses that config and `get automations` is rejected offline

### Requirement: Timeout durations
`--timeout` SHALL take a positive whole decimal number followed by `s`, `m`, `h` or `d`. Invalid durations fail with `usage_error` before connecting. This does not change the recorder time window or the state condition of `watch`.

#### Scenario: No implicit seconds
- **WHEN** using `--timeout 60` on restart or watch
- **THEN** reject it without contacting HA; `60s` and `1m` specify the same deadline

### Requirement: Event context selection
`logbook` and `traces` SHALL use `--event-context <id>` for the HA event identifier printed as `context`. It never selects a connection. Neither command accepts `--context`.

#### Scenario: Follow an event
- **WHEN** passing a watch result's `context` to `traces --event-context`
- **THEN** the lookup uses the already selected connection
