# Spec Delta

## ADDED Requirements

### Requirement: Verify the WebSocket side
After the HTTP checks pass, verify SHALL open a WebSocket connection to the context's URL and authenticate with its token, failing with the connection errors if it cannot, and close the connection before continuing.

#### Scenario: WebSocket failure stops before SSH
- **GIVEN** `home-b` has `ssh`, its HTTP check passes, and the WebSocket endpoint is unreachable
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it fails with `unreachable` and makes no SSH call

## MODIFIED Requirements

### Requirement: Verify a context
`hactl ctx verify` SHALL check the active context, and take no context name, by running the HTTP checks, then the WebSocket check, and then the SSH checks in a fixed order. It SHALL stop at the first failing check. Context and token errors SHALL occur before any check.

#### Scenario: Active context
- **GIVEN** `home-b` is active
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it checks `home-b`

#### Scenario: Name given
- **WHEN** the user runs `hactl ctx verify home-b`
- **THEN** it fails with `usage_error` and makes no request or SSH call

#### Scenario: Missing token
- **GIVEN** `home-b` has no token, and `home-b` is active
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it fails with `token_missing` and makes no request or SSH call

#### Scenario: Stops at the first failure
- **GIVEN** `home-b`'s token is rejected, and `home-b` is active
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it fails with `unauthorized` and makes no WebSocket or SSH call

### Requirement: Verify the SSH side
After the HTTP and WebSocket checks pass, and only when the context has `ssh`, verify SHALL log in over SSH, and fail with `ssh_failed` if it cannot. On `docker` it SHALL then fail with `container_not_running` when the container is not running or the SSH user cannot query it. It SHALL then fail with `config_dir_missing` when `/config/.HA_VERSION` cannot be read: on the host for `haos`, inside the container for `docker`.

#### Scenario: No SSH target
- **GIVEN** `home-b` has no `ssh`, and `home-b` is active
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it makes no SSH call and succeeds once the HTTP and WebSocket checks pass

#### Scenario: Container stopped
- **GIVEN** a `docker` context whose container `ha` is stopped
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it fails with `container_not_running`, naming the container and the SSH target

#### Scenario: No config folder on haos
- **GIVEN** a `haos` context whose SSH add-on has no `/config`
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it fails with `config_dir_missing`, and the hint says the SSH add-on must expose the Home Assistant config at `/config`

#### Scenario: Wrong config folder
- **GIVEN** a `docker` context whose container has no readable `/config/.HA_VERSION`
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it fails with `config_dir_missing`, and the hint suggests checking `--container`

### Requirement: Verify output
When every check passes, verify SHALL print a JSON object of boolean check results: `{ "http": true, "websocket": true }` when the context has no `ssh`, or `{ "http": true, "websocket": true, "ssh": true }` when it has `ssh`. It SHALL NOT print the context's entry, the token, or HA state.

#### Scenario: All checks pass
- **GIVEN** a working `haos` context `home-a` with `ssh`, and `home-a` is active
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it exits with code 0 and prints `{ "http": true, "websocket": true, "ssh": true }`

#### Scenario: HTTP only
- **GIVEN** a working context `home-c` without `ssh`, and `home-c` is active
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it exits with code 0 and prints `{ "http": true, "websocket": true }`, omitting `ssh`
