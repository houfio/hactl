# cli Specification

## Purpose

Defines the cross-cutting contract every hactl command follows: output formats, failure output and exit status, stable error codes, validation before connecting, count-flag syntax, group help, command effects and self-describing help.

## Requirements

### Requirement: Output formats
Command results SHALL be JSON on standard output except `get packages <id> --source` (original YAML text), `logs` (plain lines), `watch` (one JSON object per line, NDJSON) and `template` (a string result as text, other results as JSON). `--help` and `--version` SHALL print text. Root help SHALL identify the `watch` stream as NDJSON and note that emitted lines can remain on standard output on failure.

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
`get`, `overview`, `search`, `related`, `logs`, `history`, `logbook`, `traces`, `watch`, `template`, `check` and `sync status` SHALL only read the instance. `ctx`, `upgrade`, `sync pull` and `sync forget` SHALL change only this machine. `call`, `restart`, `apply`, `delete` and `sync push` can change HA, and every `--dry-run` SHALL only read. Root help SHALL state this classification and that `call` also runs services that only return data.

#### Scenario: Dry-run never writes
- **WHEN** a mutating command is run with `--dry-run`
- **THEN** it changes nothing on the instance or in the workspace

#### Scenario: Root help classifies commands
- **WHEN** running `hactl --help`
- **THEN** it names every read-only command, the writers that only change this machine and every command that can change the instance

### Requirement: Input validation
Malformed arguments, flags and flag combinations SHALL fail with `usage_error` before opening any connection or SSH session. The count flags (`--limit`, `--lines` and `watch --count`) SHALL accept only decimal digits forming an integer from 1 through `Number.MAX_SAFE_INTEGER`. A flag SHALL be accepted at most once unless documented as repeatable. Boolean switches SHALL take no value and only explicitly supported negative forms such as `ctx set --no-ssh` SHALL be accepted.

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
- **WHEN** a user supplies `--dry-run=false` or `get entities --no-count`
- **THEN** it fails with `usage_error` rather than interpreting the switch as disabled

### Requirement: Help
Every command and group `--help` SHALL document its arguments, flags with defaults, output shape, effects, failure modes, prerequisites (admin token, Supervisor, SSH) and how its IDs connect to other commands. `hactl <group>` without a subcommand SHALL print that group's help and change nothing.

#### Scenario: Command help
- **WHEN** running `hactl call --help`
- **THEN** it documents the service argument, every flag, the output shape and that it can change the instance

#### Scenario: ctx alone
- **WHEN** running `hactl ctx`
- **THEN** it prints the `ctx` help listing every subcommand, and exits with code 0

### Requirement: Offline navigation
Valid help SHALL print text to stdout and exit 0 without reading tokens or operation inputs, prompting, connecting or making changes. Root help SHALL show setup and group commands by task and effect without expanding child syntax. Group help SHALL name children and show how to reach their help. Normal root help SHALL fit in 48 lines at 80 columns and point to `--help-all` for the complete error reference.

#### Scenario: Start without configuration
- **WHEN** running `hactl --help` without a context
- **THEN** setup through `ctx verify` appears in the first 24 lines at 80 columns, and the page distinguishes reads, local changes and instance changes without listing every error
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
- **WHEN** running `hactl get automations --help`
- **THEN** the page distinguishes the config `id` used by `apply` from the runtime `entity` used by `traces` and `related`, including when a config ID is absent

#### Scenario: Stop managing a workspace item
- **WHEN** a user reads `hactl sync --help` or `hactl sync push --help`
- **THEN** the page explains that a retained file can take ownership again, a missing locked file can trigger deletion or refusal, and both the file and lock entry must be outside management before pushing to leave HA untouched for that item
- **AND** push help shows `hactl sync push --dry-run` before any live push example

### Requirement: Contextual apply help
`apply <kind>` and `delete <kind>` with `--help` or `-h` SHALL document only that kind's supported operations, identity, input, prerequisites, effects, preview, results and failures without requiring an ID. Both groups SHALL show supported kinds and distinguish complete replacement, removal and local `sync forget`. Unknown or non-writable kinds SHALL fail `usage_error` (252) before connecting.

#### Scenario: Edit metadata
- **WHEN** a user requests `hactl apply entity --help`
- **THEN** show editable fields, omission and null resets, the orphan-only delete rule and how to export a complete file, edit it and preview before writing, without instructions for unrelated kinds

#### Scenario: Mirror a directory
- **WHEN** a user requests `hactl apply component -h`
- **THEN** the page shows `--dir` rather than file input, SSH requirements, removal of omitted files and the restart consequence

#### Scenario: Delete-only kind
- **WHEN** a user requests `hactl delete integration --help`
- **THEN** the example uses `delete integration <entry-id> --dry-run` and the page explains impact and the `requireRestart` result without suggesting a file update

#### Scenario: Unsupported kind
- **WHEN** a user requests `hactl apply service --help`
- **THEN** stderr names the unsupported kind and directs the user to `hactl apply --help`, and stdout is empty

### Requirement: Actionable recovery
An `apply` or `delete` hash conflict SHALL explain how to repeat the preview with the original input mode and without a stale guard. A hint SHALL NOT present an incomplete invocation as a runnable command or repeat stdin contents.

#### Scenario: File input
- **WHEN** an update using `--file` fails its hash guard
- **THEN** the hint says to repeat with the same file and `--dry-run` without `--if-hash`, or gives an equivalent valid preview

#### Scenario: Other input modes
- **WHEN** a guarded directory mirror, deletion or stdin update fails its hash guard
- **THEN** the hint retains `--dir`, the `delete` verb or `--file -` respectively and tells stdin users to supply the input again

### Requirement: Contextual pull help
`hactl sync pull <kind> --help` and `-h` SHALL work offline without an ID for every syncable kind. The page SHALL show a targeted invocation, ID source, prerequisites, workspace path, representation, lock effects, conflict handling, result fields and the consequences of pushing the exported item. General pull help SHALL advertise these pages and list supported kinds.

#### Scenario: Export entity metadata
- **WHEN** running `hactl sync pull entity -h`
- **THEN** the page identifies the entity ID, registry requirement, YAML path, rename tracking and the full-record semantics of push, including omitted fields and the ban on creating or deleting entities

#### Scenario: Mirror a component
- **WHEN** running `hactl sync pull component --help`
- **THEN** the page explains SSH, domain lookup and the mirrored directory, not a YAML file, and warns about omitted files

#### Scenario: Unsupported pull kind
- **WHEN** running `hactl sync pull integration --help` or requests an unknown kind
- **THEN** stdout is empty, stderr names the rejected kind with `usage_error` and directs the user to `hactl sync pull --help`, and the shell exit status is 252

### Requirement: Recover from a pull conflict
Pull help and conflict hints SHALL distinguish preserving edits from replacing them. They SHALL NOT imply that a Git commit resets the workspace comparison or that force resolves an occupied rename destination.

#### Scenario: Edited file
- **WHEN** a targeted pull refuses a local edit
- **THEN** the hint explains how to save the edit outside the workspace and retry, and warns that `--force` can discard edits

#### Scenario: Occupied rename destination
- **WHEN** an entity rename is blocked by a destination file or lock entry
- **THEN** the hint directs the user to inspect and resolve the destination before retrying and does not recommend forcing the pull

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

### Requirement: Editable JSON export
Every kind taking a JSON-compatible `apply --file` document SHALL support `get <plural> <id> --config`. Print only the editable JSON document using the same file form as pull. Do not create files or acquire ownership. Reject missing IDs, filters, list flags, diagnostics and unsupported kinds with `usage_error` before connecting. Fail with `not_found` for missing items or `conflict` for read-only items, without emitting a partial document.

#### Scenario: Edit without a workspace
- **WHEN** an unchanged editable JSON document is exported and piped to its matching `apply --file - --dry-run`
- **THEN** the operation is `noop` without creating a lock or writing to HA

### Requirement: Energy editing guidance
Offline Energy help SHALL use ID-free examples, distinguish built-in preferences from dashboards, identify the managed lists, explain statistic IDs and admin requirements, and reserve `energy.yaml`. Warn that apply and push clear omitted managed lists and that `{}` clears all four. Show how to export first, preview removals and check the target.

#### Scenario: Add one consumer
- **WHEN** reading `apply energy --help`
- **THEN** the user can preserve sources and consumers by editing the full `config` from `get energy` and previewing the guarded write before execution

#### Scenario: Stop managing Energy
- **WHEN** reading `sync pull energy --help`
- **THEN** it explains the fixed path, previews and `sync forget energy` without suggesting an ID or dashboard reset

### Requirement: Configuration flow navigation
Root help SHALL classify `flow available` as read-only and other flow commands as stateful without `--dry-run`. Flow help SHALL document protocol limits, admin permissions, references, expiration, input, results, errors and cancellation. Explain that starting can immediately create an entry, inspecting can advance a flow, and retrying can duplicate entries. Helper and integration help SHALL link to `flow available` and `flow options <entry-id>`.

#### Scenario: Discovery is not a compatibility promise
- **WHEN** reading `flow available --help`
- **THEN** explain that HA advertises handlers including custom integrations, options depend on the installed entry, and unsupported steps may occur later

#### Scenario: Sensitive or unsupported step
- **WHEN** reading flow help
- **THEN** explain withheld text values, incomplete sensitivity metadata, why not to supply credentials, and how to cancel a pending step without following external links

#### Scenario: Submit a complete form
- **WHEN** reading `flow submit --help`
- **THEN** show a complete form example, distinguish defaults from suggestions and warn that omitted fields can clear or reset settings rather than retain them

#### Scenario: Verify an integration update
- **WHEN** following help for a completed or uncertain options submission
- **THEN** direct users to inspect the original ID with `get integrations`, distinguish completion from runtime health and warn against blind retries

#### Scenario: Start from an existing helper
- **WHEN** following help from `get helpers` to `flow options`
- **THEN** the examples use the native config entry ID, not the helper ID or one of its generated entity IDs

#### Scenario: No simulated preview
- **WHEN** supplying `--dry-run` to `flow submit`
- **THEN** report `usage_error` before connecting
