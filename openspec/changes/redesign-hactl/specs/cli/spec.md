# Spec Delta

## ADDED Requirements

### Requirement: Offline navigation
Valid help requests SHALL print text to stdout and exit 0 without reading a token, prompting, opening a connection, reading operation inputs or changing anything. Root help SHALL show setup and group commands by task and effect before detailed error reference material, without expanding every child's syntax. Group help SHALL name its children and show how to reach their help.

#### Scenario: Start without configuration
- **WHEN** a user runs `hactl --help` without a context
- **THEN** setup through `ctx verify` appears in the first 24 lines at 80 columns, before the error list, and the page distinguishes reads, local changes and instance changes

#### Scenario: Navigate without a workspace
- **WHEN** a user runs `hactl sync` outside a workspace
- **THEN** it prints the same help as `hactl sync --help`, including how to inspect pull and push separately, without accessing the keychain or HA

### Requirement: Examples before reference
Command help SHALL show purpose, usage and a valid invocation within the first 24 lines at 80 columns, before exhaustive options or field lists. `call`, `apply` and `sync push` SHALL show a dry run before a real write. Help SHALL retain arguments, defaults, effects, prerequisites, output, failures and ID relationships on the relevant page.

#### Scenario: Preview before applying
- **WHEN** a user runs `hactl apply --help`
- **THEN** the first example includes the kind, ID, input and `--dry-run`, before the capability table and any live write example

#### Scenario: Restart has no preview
- **WHEN** a user runs `hactl restart --help`
- **THEN** it states before the example that the command restarts the instance and does not support `--dry-run`

#### Scenario: Identify the right automation value
- **WHEN** a user runs `hactl get automations --help`
- **THEN** the page distinguishes the config `id` used by `apply` from the runtime `entity` used by `traces` and `related`, including when a config ID is absent

#### Scenario: Stop managing a workspace item
- **WHEN** a user reads `hactl sync --help` or `hactl sync push --help`
- **THEN** the page explains that a retained file can take ownership again, a missing locked file can trigger deletion or refusal, and both the file and lock entry must be outside management before pushing to leave HA untouched for that item
- **AND** push help shows `hactl sync push --dry-run` before any live push example

### Requirement: Contextual apply help
`hactl apply <kind> --help` and its `-h` equivalent SHALL document only that writable kind's supported operations, ID source, input, prerequisites, effects, preview, results and failure conditions without requiring an ID. `apply --help` SHALL list supported kinds, explain shared rules and advertise contextual help. Explicit requests for unknown or non-writable kinds SHALL fail with `usage_error` (252) before connecting.

#### Scenario: Edit metadata
- **WHEN** a user requests `hactl apply entity --help`
- **THEN** the page shows a file example, editable fields, how omission differs from null, the orphan-only delete rule and a preview, without instructions for unrelated kinds

#### Scenario: Mirror a directory
- **WHEN** a user requests `hactl apply component -h`
- **THEN** the page shows `--dir` rather than file input, SSH requirements, removal of omitted files and the restart consequence

#### Scenario: Delete-only kind
- **WHEN** a user requests `hactl apply integration --help`
- **THEN** the example uses `--delete --dry-run` and the page explains impact and the `requireRestart` result without suggesting a file update

#### Scenario: Unsupported kind
- **WHEN** a user requests `hactl apply service --help`
- **THEN** stderr names the unsupported kind and directs the user to `hactl apply --help`, and stdout is empty

### Requirement: Actionable recovery
An `apply` hash conflict SHALL explain how to repeat the preview with the original input mode and without a stale guard. A hint SHALL NOT present an incomplete invocation as a runnable command or repeat stdin contents.

#### Scenario: File input
- **WHEN** an update using `--file` fails its hash guard
- **THEN** the hint says to repeat with the same file and `--dry-run` without `--if-hash`, or gives an equivalent valid preview

#### Scenario: Other input modes
- **WHEN** a guarded directory mirror, deletion or stdin update fails its hash guard
- **THEN** the hint retains `--dir`, `--delete` or `--file -` respectively and tells stdin users to supply the input again
