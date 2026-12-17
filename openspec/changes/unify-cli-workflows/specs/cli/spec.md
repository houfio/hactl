## MODIFIED Requirements

### Requirement: Output formats
Command results SHALL be JSON on standard output except `get package <id> --source` (original YAML text), `logs` (plain lines), `watch` (one JSON object per line, NDJSON) and `template` (a string result as text, other results as JSON). `--help` and `--version` SHALL print text. Root help SHALL identify the `watch` stream as NDJSON and note that emitted lines can remain on standard output on failure.

#### Scenario: JSON result
- **WHEN** a read command with JSON output succeeds
- **THEN** it prints one JSON document on standard output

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
- **WHEN** a user supplies `--dry-run=false` or `get entity --no-count`
- **THEN** it fails with `usage_error` rather than interpreting the switch as disabled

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

## ADDED Requirements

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
