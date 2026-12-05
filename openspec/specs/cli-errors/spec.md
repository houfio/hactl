# CLI errors Specification

## Purpose

Defines the shared failure contract for hactl commands.

## Requirements

### Requirement: Failure output and exit status
A failure SHALL exit with status 251 for an unknown command, 252 for bad flags or arguments, and 1 for other failures. Standard error SHALL start with a stable code and a message, optionally followed by a short `hint:` line. Standard output SHALL be empty except for lines already printed by a streaming command whose specification defines that exception, such as `logs --follow`. A command MAY specify a distinct exit status for a non-error outcome; that outcome is not subject to the failure output rules.

#### Scenario: Failed command
- **WHEN** a command fails because its named resource is missing
- **THEN** it exits with status 1, prints a `not_found` error on standard error, and prints nothing on standard output

#### Scenario: Lost followed log
- **GIVEN** `hactl logs --follow` has printed lines
- **WHEN** the connection is lost
- **THEN** it exits with status 1 and reports `unreachable` on standard error without removing the lines already printed

### Requirement: Stable error codes
The CLI SHALL use stable codes for expected failures. Shared codes are `usage_error`, `config_error`, `context_not_found`, `no_context`, `token_missing`, `keychain_unavailable`, `unreachable`, `timeout`, `unauthorized`, `ha_error`, `ssh_not_configured`, `ssh_failed`, `install_mismatch`, `container_not_running`, `config_dir_missing`, `not_found`, `not_a_binary`, `upgrade_not_writable` and `download_failed`. Command specifications MAY define additional stable codes for their expected failures. Unexpected command failures SHALL use `internal_error`.

#### Scenario: Unexpected command exception
- **WHEN** a running command throws an error with no assigned CLI code
- **THEN** standard error starts with `internal_error`
