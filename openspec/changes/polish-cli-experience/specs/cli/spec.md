# Spec Delta

## MODIFIED Requirements

### Requirement: Offline navigation
Valid help SHALL print text to stdout and exit 0 without reading tokens or operation inputs, prompting, connecting or making changes. Root help SHALL show setup and group commands by task and effect without expanding child syntax. Group help SHALL name children and show how to reach their help. Normal root help SHALL fit in 48 lines at 80 columns and point to `--help-all` for the complete error reference.

#### Scenario: Start without configuration
- **WHEN** a user runs `hactl --help` without a context
- **THEN** setup through `ctx verify` appears in the first 24 lines at 80 columns, and the page distinguishes reads, local changes and instance changes without listing every error
- **AND** the page retains output formats, redaction limits, exit statuses and headless selection

#### Scenario: Navigate without a workspace
- **WHEN** a user runs `hactl sync` outside a workspace
- **THEN** it prints the same help as `hactl sync --help`, including how to inspect pull and push separately, without accessing the keychain or HA

#### Scenario: Diagnose a failure offline
- **WHEN** the user runs `hactl --help-all` or `hactl -H`
- **THEN** the extended root page lists every stable error code and its meaning after setup and command groups

## ADDED Requirements

### Requirement: Contextual pull help
`hactl sync pull <kind> --help` and `-h` SHALL work offline without an ID for every syncable kind. The page SHALL show a targeted invocation, ID source, prerequisites, workspace path, representation, lock effects, conflict handling, result fields and the consequences of pushing the exported item. General pull help SHALL advertise these pages and list supported kinds.

#### Scenario: Export entity metadata
- **WHEN** a user runs `hactl sync pull entity -h`
- **THEN** the page identifies the entity ID, registry requirement, YAML path, rename tracking and the full-record semantics of push, including omitted fields and the ban on creating or deleting entities

#### Scenario: Mirror a component
- **WHEN** a user runs `hactl sync pull component --help`
- **THEN** the page explains SSH, domain lookup and the mirrored directory, not a YAML file, and warns about omitted files

#### Scenario: Unsupported pull kind
- **WHEN** a user runs `hactl sync pull integration --help` or requests an unknown kind
- **THEN** stdout is empty, stderr names the rejected kind with `usage_error` and directs the user to `hactl sync pull --help`, and the shell exit status is 252

### Requirement: Recover from a pull conflict
Pull help and conflict hints SHALL distinguish preserving edits from replacing them. They SHALL NOT imply that a Git commit resets the workspace comparison or that force resolves an occupied rename destination.

#### Scenario: Edited file
- **WHEN** a targeted pull refuses a local edit
- **THEN** the hint explains how to save the edit outside the workspace and retry, and warns that `--force` can discard edits

#### Scenario: Occupied rename destination
- **WHEN** an entity rename is blocked by a destination file or lock entry
- **THEN** the hint directs the user to inspect and resolve the destination before retrying and does not recommend forcing the pull
