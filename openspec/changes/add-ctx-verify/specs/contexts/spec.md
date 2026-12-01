# Spec Delta

## ADDED Requirements

### Requirement: Verify a context
`hactl ctx verify [name]` SHALL check the named context, or the active one when no name is given, by running the HTTP checks and then the SSH checks in a fixed order. It SHALL stop at the first failing check. Context and token errors SHALL occur before any check. A name together with `--context` SHALL fail with `usage_error`.

#### Scenario: Active context
- **GIVEN** `home-b` is active
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it checks `home-b`

#### Scenario: Named context
- **GIVEN** `home-a` is active
- **WHEN** the user runs `hactl ctx verify home-b`
- **THEN** it checks `home-b`, and the selection is unchanged

#### Scenario: Name and flag
- **WHEN** the user runs `hactl ctx verify home-b --context home-a`
- **THEN** it fails with `usage_error` and makes no request

#### Scenario: Missing token
- **GIVEN** `home-b` has no token
- **WHEN** the user runs `hactl ctx verify home-b`
- **THEN** it fails with `token_missing` and makes no request or SSH call

#### Scenario: Stops at the first failure
- **GIVEN** `home-b`'s token is rejected
- **WHEN** the user runs `hactl ctx verify home-b`
- **THEN** it fails with `unauthorized` and makes no SSH call

### Requirement: Verify the HTTP side
Verify SHALL request `/api/config` with the context's token, failing with the connection errors. It SHALL then fail with `install_mismatch` when HA reports the `hassio` component on a `docker` context, or does not report it on a `haos` context.

#### Scenario: docker context on a HAOS host
- **GIVEN** `home-b` has `install` `docker` and HA reports the `hassio` component
- **WHEN** the user runs `hactl ctx verify home-b`
- **THEN** it fails with `install_mismatch`, and the hint suggests `hactl ctx set home-b --install haos`

### Requirement: Verify the SSH side
After the HTTP checks pass, and only when the context has `ssh`, verify SHALL log in over SSH, and fail with `ssh_failed` if it cannot. On `docker` it SHALL then fail with `container_not_running` when the container is not running or the SSH user cannot query it. It SHALL then fail with `config_dir_missing` when `<configDir>/.HA_VERSION` cannot be read.

#### Scenario: No SSH target
- **GIVEN** `home-b` has no `ssh`
- **WHEN** the user runs `hactl ctx verify home-b`
- **THEN** it makes no SSH call and succeeds once the HTTP checks pass

#### Scenario: Container stopped
- **GIVEN** a `docker` context whose container `homeassistant` is stopped
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it fails with `container_not_running`, naming the container and the SSH target

#### Scenario: Wrong config folder
- **GIVEN** `home-b`'s `configDir` does not contain `.HA_VERSION`
- **WHEN** the user runs `hactl ctx verify home-b`
- **THEN** it fails with `config_dir_missing`, naming the folder, and the hint suggests `hactl ctx set home-b --config-dir <path>`

### Requirement: Verify output
When every check passes, verify SHALL print as JSON the context name, `url`, `install`, and HA `version` and `state`. When the context has `ssh`, it SHALL also print `ssh`, `configDir`, and on `docker` the `container`. The token SHALL NOT appear in it.

#### Scenario: All checks pass
- **GIVEN** a working `haos` context `home-a`
- **WHEN** the user runs `hactl ctx verify home-a`
- **THEN** it exits with code 0 and prints `context`, `url`, `install`, `version`, `state`, `ssh` and `configDir`

#### Scenario: HTTP only
- **GIVEN** a working context `home-c` without `ssh`
- **WHEN** the user runs `hactl ctx verify home-c`
- **THEN** it exits with code 0 and prints `context`, `url`, `install`, `version` and `state`, without `ssh`, `configDir` or `container`

## MODIFIED Requirements

### Requirement: Context fields
A context SHALL have a `name` matching `^[a-z0-9][a-z0-9-]*$`, a `url`, and an `install` of `haos` or `docker`. Both MAY have `ssh`, which has no default: a context without `ssh` has no SSH access. `docker` contexts MAY have `container`; `haos` contexts MUST NOT have `container`. Both MAY have `configDir`.

#### Scenario: haos defaults
- **GIVEN** a `haos` context with url `https://ha.local:8123` and no `ssh` or `configDir`
- **THEN** `configDir` resolves to `/config` and `ssh` stays unset

#### Scenario: docker defaults
- **GIVEN** a `docker` context without `configDir` or `container`
- **THEN** `configDir` resolves to `/opt/homeassistant/config` and `container` to `homeassistant`

#### Scenario: docker without SSH
- **WHEN** the user runs `hactl ctx set home-c --url https://ha.example.ts.net --install docker`
- **THEN** `home-c` is saved without `ssh`

### Requirement: Create or update a context
`hactl ctx set <name>` SHALL create the context (requiring `--url` and `--install`) or update only the given fields of an existing one, validating the result before writing. It SHALL NOT change the selected context.

#### Scenario: Create
- **WHEN** the user runs `hactl ctx set home-b --url https://ha.example.ts.net --install docker --ssh lex@server`
- **THEN** `home-b` is saved with those fields and the selected context is unchanged

#### Scenario: Partial update
- **GIVEN** `home-b` exists
- **WHEN** the user runs `hactl ctx set home-b --ssh lex@other`
- **THEN** only `ssh` changes

#### Scenario: Invalid input
- **WHEN** the name is invalid, `--install` is missing on create, or `--container` is given for `haos`
- **THEN** it fails with `usage_error` naming the problem, and nothing is written

### Requirement: Errors
Every failure SHALL exit non-zero, print nothing on standard output, and print to standard error a stable code (`config_error`, `context_not_found`, `no_context`, `token_missing`, `keychain_unavailable`, `usage_error`, the connection codes, `install_mismatch`, `container_not_running`, `config_dir_missing`) with a next step. Context errors SHALL occur before any network or SSH call.

#### Scenario: Error shape
- **WHEN** any command in this spec fails
- **THEN** standard error starts with the code and includes a next step, and standard output is empty
