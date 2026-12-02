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
