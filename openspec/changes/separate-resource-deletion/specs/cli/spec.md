# Spec Delta

## MODIFIED Requirements

### Requirement: Command effects
`get`, `overview`, `search`, `related`, `logs`, `history`, `logbook`, `traces`, `watch`, `template`, `check` and `sync status` SHALL only read the instance. `ctx`, `upgrade`, `sync pull` and `sync forget` SHALL change only this machine. `call`, `restart`, `apply`, `delete` and `sync push` can change HA, and every `--dry-run` SHALL only read. Root help SHALL state this classification and that `call` also runs services that only return data.

#### Scenario: Dry-run never writes
- **WHEN** a mutating command is run with `--dry-run`
- **THEN** it changes nothing on the instance or in the workspace

#### Scenario: Root help classifies commands
- **WHEN** running `hactl --help`
- **THEN** it names every read-only command, the writers that only change this machine and every command that can change the instance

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
