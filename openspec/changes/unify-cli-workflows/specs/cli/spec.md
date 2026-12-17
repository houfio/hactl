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
- **THEN** the example uses `delete integration <entry-id> --dry-run` and the page explains impact and the `restartRequired` result without suggesting a file update

#### Scenario: Unsupported kind
- **WHEN** a user requests `hactl apply service --help`
- **THEN** stderr names the unsupported kind and directs the user to `hactl apply --help`, and stdout is empty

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
- **THEN** it explains that ordinary status compares files and lock entries while `--unmanaged` explicitly discovers additional HA items, and directs users to `sync pull --dry-run` for local effects including skipped edits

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
- **THEN** direct users to inspect the original ID with `get integration`, distinguish completion from runtime health and warn against blind retries

#### Scenario: Start from an existing helper
- **WHEN** following help from `get helper` to `flow options`
- **THEN** the examples use the native config entry ID, not the helper ID or one of its generated entity IDs

#### Scenario: No simulated preview
- **WHEN** supplying `--dry-run` to `flow submit`
- **THEN** report `usage_error` before connecting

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

## REMOVED Requirements

### Requirement: Editable JSON export
**Reason**: The export is a resource read, not a cross-command convention.
**Migration**: See [editable JSON export](../resources/spec.md#requirement-editable-json-export).
