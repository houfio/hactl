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
Expected failures SHALL use stable codes: `usage_error`, `config_error`, `context_not_found`, `no_context`, `read_only`, `token_missing`, `keychain_unavailable`, `unreachable`, `timeout`, `unauthorized`, `ha_error`, `ssh_not_configured`, `ssh_failed`, `install_mismatch`, `container_not_running`, `config_dir_missing`, `config_invalid`, `not_found`, `not_a_binary`, `upgrade_not_writable`, `download_failed` and `conflict`. Unexpected failures SHALL use `internal_error`.

#### Scenario: Unexpected command exception
- **WHEN** a running command throws an error with no assigned CLI code
- **THEN** standard error starts with `internal_error`

#### Scenario: Context refuses an operation
- **WHEN** the selected context's mode prevents an operation
- **THEN** the command exits 1 with empty stdout and stderr starting with `read_only` and naming the context
- **AND** the hint directs the user to check `hactl context list` before choosing a writable context

### Requirement: Command effects
`get`, `overview`, `search`, `related`, `logs`, `history`, `logbook`, `traces`, `watch`, `template`, `check`, `flow available` and `sync status` SHALL only read HA. Except for authentication, `context`, `download`, `upgrade`, `sync pull` and `sync forget` change only local state. `call`, `restart`, `apply`, `delete`, `init packages`, other `flow` commands and `sync push` can change HA. Dry runs SHALL only read. Root help SHALL classify effects and note `call` includes data-only services.

#### Scenario: Dry-run never writes
- **WHEN** a mutating command is run with `--dry-run`
- **THEN** it changes nothing on the instance or in the workspace

#### Scenario: Root help classifies commands
- **WHEN** running `hactl --help`
- **THEN** it names every read-only command, the writers that only change this machine and every command that can change the instance

#### Scenario: Understand the scope of protection
- **WHEN** running `hactl context --help`
- **THEN** it explains that read-only mode blocks instance changes through hactl but does not restrict credentials, local profile edits or other contexts

#### Scenario: Download through a read-only context
- **WHEN** running `hactl download` with a `read-only` context
- **THEN** it saves the file, as only this machine changes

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
Every command and group `--help` SHALL document its arguments, flags with defaults, output shape, effects, failure modes, prerequisites (admin token, Supervisor, SSH) and how its IDs connect to other commands. Bare navigation groups SHALL print their help and change nothing. Bare `apply` and `delete` require a kind; `sync pull` without a kind remains a workspace operation. There SHALL be no implicit `help` subcommands.

#### Scenario: Command help
- **WHEN** running `hactl call --help`
- **THEN** it documents the service argument, every flag, the output shape and that it can change the instance

#### Scenario: context alone
- **WHEN** running `hactl context`
- **THEN** it prints the `context` help listing every subcommand, and exits with code 0

#### Scenario: Canonical child help
- **WHEN** running `hactl get help entity`
- **THEN** fail offline with an unknown command and point to `hactl get --help` rather than invoking child help

### Requirement: Offline navigation
Valid help SHALL print text to stdout and exit 0 without reading tokens or operation inputs, prompting, connecting or making changes. Root help SHALL show setup and group commands by task and effect, one entry per line without expanding child syntax. Keep lines within 80 columns. Point to `--errors` for the complete error reference. Group help SHALL name children and show how to reach their help.

#### Scenario: Start without configuration
- **WHEN** running `hactl --help` without a context
- **THEN** setup through `context verify` appears in the first 24 lines at 80 columns, and the page distinguishes reads, local changes and instance changes without listing every error
- **AND** the page retains output formats, redaction limits, exit statuses and headless selection

#### Scenario: Navigate without a workspace
- **WHEN** running `hactl sync` outside a workspace
- **THEN** it prints the same help as `hactl sync --help`, including how to inspect pull and push separately, without accessing the keychain or HA

#### Scenario: Diagnose a failure offline
- **WHEN** running `hactl --errors`
- **THEN** print every stable code and `internal_error` with meanings and relevant recovery guidance, without repeating root help

#### Scenario: Discover operations without a manual
- **WHEN** reading `hactl --help`
- **THEN** identify statistics under history, configuration search under search, reverse references under related, deployed reference validation under check and unmanaged discovery under sync status
- **AND** distinguish read-only flow discovery from stateful flows, local sync operations from push and previewable changes from restart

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

### Requirement: Long-form options only
All hactl options SHALL use long names without short aliases. Use `--help` at every level and root `--version` for the installed version. Reject `-h`, `-H` and `-v` as switches offline with `usage_error` and exit 252. Do not consume retired switches as missing option values. Preserve `-` for standard input where supported and `--` to end option parsing.

#### Scenario: Short help is retired throughout the tree
- **WHEN** running `hactl -h`, `hactl get -h` or `hactl sync pull entity -h`
- **THEN** leave stdout empty and point to the corresponding `--help` invocation without executing an operation

#### Scenario: Version has one spelling
- **WHEN** running `hactl -v`
- **THEN** fail offline with exit 252 and point to `hactl --version`

#### Scenario: Literal short-looking argument
- **WHEN** running `hactl search -- -h`
- **THEN** treat `-h` as the search text, not a switch

### Requirement: Standalone error reference
`--errors` SHALL be an offline, root-only text lookup with exit 0 and empty stderr. Reject combinations with commands, arguments or other options, and reject obsolete `--help-all` and `-H` as flags before execution. Help and reference switches SHALL NOT silently become missing option values. Preserve literal arguments after `--`.

#### Scenario: Mixed invocation
- **WHEN** running `hactl --errors restart` or `hactl restart --errors`
- **THEN** return `usage_error` with exit 252, empty stdout and no connection or restart

#### Scenario: Old reference switch
- **WHEN** invoking `hactl --help-all` or `hactl -H`
- **THEN** fail offline with exit 252 and direct the user to `hactl --errors`

#### Scenario: Missing value before reference
- **WHEN** invoking `hactl apply automation evening --file --errors`
- **THEN** reject the missing file value without reading files or contacting HA

### Requirement: Navigation before reference
Group help SHALL start its child index within the first 24 lines before long explanations. List each child once in the index, combining resource capabilities with navigation where applicable. Preserve usage, prerequisites, safety notices and preview-first examples. Leaf help SHALL put arguments and options after examples and before detailed reference text. Clearly label output and separate applicable behaviour, safety, recovery and related command guidance.

#### Scenario: Choose a resource
- **WHEN** reading `hactl get --help`
- **THEN** one list describes each kind, whether an ID applies, supported read and write operations and restrictions, without a second command table

#### Scenario: Find write safeguards
- **WHEN** reading `hactl apply automation --help` directly
- **THEN** see the write warning, dry-run example, arguments and options before detailed output
- **AND** learn how to export the complete document, avoid omitted-field resets, guard the write and handle conflicts without needing another page

### Requirement: Copyable examples
Help SHALL keep each example invocation intact on a single line of at most 80 columns including indentation. Use concrete, syntactically valid example values rather than shell-active placeholders. Where input is required, explain how to supply it. Preserve the intended arguments and flags when copied; never execute examples to render help.

#### Scenario: Multiple metrics
- **WHEN** reading an example requesting both minimum and maximum from `history`
- **THEN** both `--metric` options and their values appear on the same invocation line

### Requirement: Contextual usage recovery
Command and option parsing failures SHALL preserve existing exit statuses and direct users to the deepest recognized command's `--help` when no more specific recovery applies. Use only registered command names in help paths, never option values or resource IDs. Preserve more actionable diagnostics.

#### Scenario: Incorrect option
- **WHEN** running `hactl get entity light.kitchen --bogus`
- **THEN** fail offline with exit 252 and point to `hactl get entity --help`

#### Scenario: Unknown command
- **WHEN** running `hactl nonexistent`
- **THEN** fail offline with exit 251 and point to `hactl --help`

### Requirement: Help organized by decision
Built-in help SHALL distinguish modes in usage for `history`, `related` and `watch`. Group options by purpose on `history`, `watch`, `get entity` and `call`. Separate preview and guard options from write overrides on `apply` and `sync push`. Keep meaningful filters, mode restrictions, defaults, output and safety information on the relevant help page.

#### Scenario: Choose the right mode
- **WHEN** inspecting history help
- **THEN** distinguish raw changes, statistic samples and hourly coverage and identify which modes support metrics and limits

#### Scenario: Bound a stream
- **WHEN** inspecting watch help
- **THEN** distinguish event selection from state selectors and identify which stop conditions work for each mode

#### Scenario: Review a write
- **WHEN** inspecting push help
- **THEN** distinguish advisory `--dry-run --references` from `--force` and `--allow-unknown-refs` and explain what each override permits

### Requirement: Authentication effects
Login and logout SHALL manage credentials and HA sessions, not HA resources. Session renewal is authentication, permitted for reads and previews without granting write access. Root and context help SHALL show browser login first, manual and headless alternatives, and distinguish logout from local profile deletion.

#### Scenario: Interactive setup
- **WHEN** reading root help
- **THEN** the setup uses `context login` after `context set` without requiring a manually created token

#### Scenario: Manual setup
- **WHEN** reading `hactl context login --help`
- **THEN** it explains browser and keychain prerequisites, the value-less `--token` switch, verification before replacement, environment precedence and recovery after failed login
