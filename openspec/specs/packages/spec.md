# packages Specification

## Purpose

Manage a named Home Assistant YAML package as source without claiming ownership of its runtime entities.

## Requirements

### Requirement: Native package directory
Package operations other than initialization SHALL use the active SSH config directory and require `packages: !include_dir_named packages` directly under `homeassistant` with an existing flat directory. Use lowercase HA slug IDs as filenames without extension. Reject `secrets`, unsafe paths, links, nested YAML and ambiguous or unsupported layouts. Never change the include or follow it outside that directory.

#### Scenario: Missing setup
- **WHEN** applying a package without the layout
- **THEN** refuse without enabling packages implicitly

#### Scenario: Ambiguous loading
- **WHEN** another directory below `packages` contains a same-named YAML file
- **THEN** fail with `config_error` instead of reading or overwriting a shadowed definition

#### Scenario: Unsupported include
- **WHEN** the user configured `!include_dir_merge_named` instead
- **THEN** explain the supported layout without changing the main configuration

### Requirement: Explicit package initialization
`init packages` SHALL use SSH to create the missing directory and add the missing direct include without reformatting configuration.yaml. Back up the original before replacement, refuse drift and unsafe or ambiguous layouts, and verify changes. Report actions and any backup path without configuration contents. Never activate automatically.

#### Scenario: Preview and repeat
- **WHEN** previewing with `--dry-run` or repeating initialization on a configured installation
- **THEN** make no changes and create no backup

### Requirement: Inspect original source
`get packages` SHALL list IDs; `get packages <id>` SHALL return `{ id, path, size, hash }` with config-relative path and byte count. `--source` requires exactly one ID without filters or list options and SHALL export UTF-8 source without reformatting or appending a newline. Reject incompatible flags with `usage_error`. Fail closed rather than export modified content if token redaction would change the source.

#### Scenario: Exact round trip
- **WHEN** piping `get packages heating --source` to `apply package heating --file - --dry-run` without intervening edits
- **THEN** report `noop` even for comments, CRLF and a missing final newline

### Requirement: Guarded package writes
`apply package <id> --file <path|->` SHALL replace one whole file; `delete package <id>` SHALL remove only that file. Use byte hashes for guards. Refuse concurrent changes detected before replacement, preserve other files and verify bytes or absence before reporting success. Changed files SHALL report `restartRequired: true` conservatively. Never auto-check, reload or restart.

#### Scenario: File changed remotely
- **WHEN** a guarded replacement encounters a different remote hash
- **THEN** fail with `conflict` without overwriting the remote edit

#### Scenario: Configuration still pending
- **WHEN** verification succeeds
- **THEN** help distinguishes file verification from HA validation and runtime activation, showing `check --strict` and a separate `restart`
