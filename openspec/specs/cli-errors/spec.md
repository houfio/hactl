# CLI errors Specification

## Purpose

Defines the shared failure contract for hactl commands.

## Requirements

### Requirement: Failure output and exit status
Failures SHALL exit with status 251 for an unknown command, 252 for bad flags or arguments, and 1 otherwise. Standard error SHALL begin with a stable code and message, optionally followed by a short `hint:` line. Standard output SHALL be empty except for lines already printed by a streaming command whose spec allows it (`logs --follow` and `watch`). Commands MAY define a distinct exit status for non-error outcomes outside these failure rules, as `diff --exit-code` does.

#### Scenario: Failed command
- **WHEN** a command fails because its named resource is missing
- **THEN** it exits with status 1, prints a `not_found` error on standard error, and prints nothing on standard output

#### Scenario: Lost followed log
- **GIVEN** `hactl logs --follow` has printed lines
- **WHEN** the connection is lost
- **THEN** it exits with status 1 and reports `unreachable` on standard error without removing the lines already printed

### Requirement: Stable error codes
Expected failures SHALL use stable codes: `usage_error`, `config_error`, `context_not_found`, `no_context`, `token_missing`, `keychain_unavailable`, `unreachable`, `timeout`, `unauthorized`, `ha_error`, `ssh_not_configured`, `ssh_failed`, `install_mismatch`, `container_not_running`, `config_dir_missing`, `config_invalid`, `not_found`, `not_a_binary`, `upgrade_not_writable`, `download_failed` and `conflict`. Unexpected failures SHALL use `internal_error`.

#### Scenario: Unexpected command exception
- **WHEN** a running command throws an error with no assigned CLI code
- **THEN** standard error starts with `internal_error`

### Requirement: Streaming NDJSON output exception
`hactl watch` streams one JSON object per line (NDJSON) rather than a single JSON document. If HA drops the connection (`unreachable`) or `--until` is unmet when `--timeout` expires (`timeout`) after lines have already been written, previously emitted lines SHALL remain on standard output while the error is written to standard error.

#### Scenario: Root help describes streaming output
- **WHEN** the user runs `hactl --help`
- **THEN** the output and error guidance identifies `watch` as an NDJSON stream and explains that already emitted lines can remain on stdout on failure

#### Scenario: Drop after output
- **GIVEN** `hactl watch` has already printed one event line
- **WHEN** HA drops the WebSocket connection
- **THEN** the printed line stays on standard output and `hactl watch` fails with `unreachable` on standard error
