# Replacement help

## ADDED Requirements

### Requirement: Editable JSON export
Every kind taking `apply --file` SHALL support `get <plural> <id> --config`. Print only the editable JSON document using the same file form as pull. Do not create files or acquire ownership. Reject missing IDs, filters, list flags, diagnostics and unsupported kinds with `usage_error` before connecting. Fail with `not_found` for missing items or `conflict` for read-only items, without emitting a partial document.

#### Scenario: Edit without a workspace
- **WHEN** an unchanged writable item is exported and piped to its matching `apply --file - --dry-run`
- **THEN** the operation is `noop` without creating a lock or writing to HA

## MODIFIED Requirements

### Requirement: Contextual apply help
`hactl apply <kind> --help` and `-h` SHALL document only that kind's supported operations, identity, input, prerequisites, effects, preview, results and failures without requiring an ID. `apply --help` SHALL list supported kinds, advertise contextual help and explain complete replacement. Unknown or non-writable kinds SHALL fail `usage_error` (252) before connecting.

#### Scenario: Edit metadata
- **WHEN** a user requests `hactl apply entity --help`
- **THEN** show editable fields, omission and null resets, the orphan-only delete rule and how to export a complete file, edit it and preview before writing, without instructions for unrelated kinds

#### Scenario: Mirror a directory
- **WHEN** a user requests `hactl apply component -h`
- **THEN** the page shows `--dir` rather than file input, SSH requirements, removal of omitted files and the restart consequence

#### Scenario: Delete-only kind
- **WHEN** a user requests `hactl apply integration --help`
- **THEN** the example uses `--delete --dry-run` and the page explains impact and the `requireRestart` result without suggesting a file update

#### Scenario: Unsupported kind
- **WHEN** a user requests `hactl apply service --help`
- **THEN** stderr names the unsupported kind and directs the user to `hactl apply --help`, and stdout is empty
