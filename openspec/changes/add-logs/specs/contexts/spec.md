# Spec Delta

## ADDED Requirements

### Requirement: URL without credentials
A context `url` SHALL NOT contain a user name or password. `ctx set` SHALL reject one with `usage_error`, and a command reading one from `contexts.json` SHALL fail with `config_error`. Neither message SHALL repeat the user name or password.

#### Scenario: Setting a URL with a password
- **WHEN** the user runs `hactl ctx set home-b --url https://u:hunter2@b.example --install haos`
- **THEN** it fails with `usage_error` not containing `hunter2`, and nothing is written

#### Scenario: Stored URL with a password
- **GIVEN** `contexts.json` holds such a URL
- **WHEN** the user runs `hactl ctx list`
- **THEN** it fails with `config_error` naming the file and `url`, without the password

### Requirement: Error codes
The stable code of a failure SHALL be one of `usage_error`, `config_error`, `context_not_found`, `no_context`, `token_missing`, `keychain_unavailable`, the connection codes, `install_mismatch`, `container_not_running` or `config_dir_missing`. Context errors SHALL occur before any network or SSH call.

#### Scenario: Undefined context
- **GIVEN** the selected context is not defined
- **WHEN** a command that talks to Home Assistant runs
- **THEN** it fails with `context_not_found` and makes no network or SSH call

## MODIFIED Requirements

### Requirement: Errors
Every failure SHALL exit with code 251 or 252 for `usage_error` (an unknown command, or bad flags or arguments) and 1 otherwise, print nothing on standard output (except the lines a followed log already printed), and print to standard error a stable code and a message, followed by a short `hint:` line only when the next step is not clear from the message.

#### Scenario: Error shape
- **WHEN** any command in this spec fails
- **THEN** standard error starts with the code, and standard output is empty
