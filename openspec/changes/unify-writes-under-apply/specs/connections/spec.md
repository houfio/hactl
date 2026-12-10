## ADDED Requirements

### Requirement: Requests use the context's URL and token
HTTP requests and WebSocket connections SHALL go only to the context's normalized base URL, keeping a path prefix, WebSockets at `/api/websocket` with `ws` or `wss`. HTTP SHALL carry the token as a bearer `Authorization` header and not follow redirects; a WebSocket SHALL send it only in the auth message, then MAY send commands with parameters and subscribe to events. The token SHALL NOT appear in a URL, process argument or output.

#### Scenario: Token sent as a header
- **GIVEN** `home-b` has a stored token
- **WHEN** a command sends a request to `home-b`
- **THEN** the request goes to `home-b`'s `url` with the token in the `Authorization` header, and no child process receives the token

#### Scenario: WebSocket
- **GIVEN** `home-b` has url `https://ha.example`
- **WHEN** a command reads over WebSocket
- **THEN** it connects to `wss://ha.example/api/websocket` and sends the token only in the auth message

### Requirement: Connection failures
A DNS, connection or TLS failure, a refused redirect (hinting to configure the final URL), a connection lost while waiting, or no answer within 10 seconds SHALL fail with `unreachable` naming the URL and cause. A non-2xx HTTP status, a WebSocket `success: false`, or a body that is not what HA's API returns SHALL fail with `ha_error` naming the request and HA's status or message.

#### Scenario: Timeout
- **GIVEN** the context's URL does not answer within 10 seconds
- **WHEN** a command sends a request
- **THEN** it fails with `unreachable`, naming the URL and the timeout

#### Scenario: Not Home Assistant
- **GIVEN** the context's URL serves a page that is not HA's API
- **WHEN** a command requests `/api/config`
- **THEN** it fails with `ha_error`, saying the response is not what HA returns

### Requirement: SSH access
A command that needs SSH SHALL fail with `ssh_not_configured` before any network call when the context has no `ssh`, hinting `hactl ctx set <name> --ssh <target>`. SSH SHALL run in batch mode with strict host-key checking and a 10-second connect timeout, never prompting, with remote arguments quoted. A connection or login failure, or a missing `ssh` binary, SHALL fail with `ssh_failed` naming the target; for an unknown or changed host key the hint SHALL say to verify it with `ssh <target>`.

#### Scenario: No SSH target
- **GIVEN** `home-c` has no `ssh`
- **WHEN** a command that needs SSH runs against `home-c`
- **THEN** it fails with `ssh_not_configured`, and the hint names `hactl ctx set home-c --ssh <target>`

#### Scenario: Unknown host key
- **GIVEN** the SSH target's host key is not in `known_hosts`
- **WHEN** a command makes an SSH call
- **THEN** it fails with `ssh_failed`, and the hint says to connect once with `ssh <target>` to verify the key

## REMOVED Requirements

### Requirement: HTTP requests use the context's URL and token
**Reason**: Merged into "Requests use the context's URL and token".
**Migration**: None.

### Requirement: WebSocket uses the context's URL and token
**Reason**: Merged into "Requests use the context's URL and token".
**Migration**: None.

### Requirement: WebSocket commands may carry parameters and subscribe to events
**Reason**: Merged into "Requests use the context's URL and token".
**Migration**: None.

### Requirement: Unreachable instance
**Reason**: Merged into "Connection failures".
**Migration**: None.

### Requirement: Unexpected response
**Reason**: Merged into "Connection failures".
**Migration**: None.

### Requirement: WebSocket failures
**Reason**: Merged into "Connection failures".
**Migration**: None.

### Requirement: SSH needs a configured target
**Reason**: Merged into "SSH access".
**Migration**: None.

### Requirement: SSH is non-interactive
**Reason**: Merged into "SSH access".
**Migration**: None.

### Requirement: SSH failure
**Reason**: Merged into "SSH access".
**Migration**: None.

## MODIFIED Requirements

### Requirement: Admin refusal
When HA refuses a request or subscription to a token it otherwise accepts — an HTTP 401 on a later request while `/api/config` accepts the token, or a WebSocket `unauthorized` command error — the command SHALL fail with `ha_error` saying it needs an admin user's token, not `unauthorized`.

#### Scenario: Non-admin check refusal
- **GIVEN** `GET /api/config` accepted the token and `POST /api/config/core/check_config` returns HTTP 401
- **WHEN** the user runs `hactl check`
- **THEN** it fails with `ha_error` saying an admin token is needed, not `unauthorized`

#### Scenario: Non-admin config write refused
- **GIVEN** `GET /api/config` accepted the token and `POST /api/config/automation/config/evening_lights` returns HTTP 401
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.yaml`
- **THEN** it fails with `ha_error` saying an admin token is needed, not `unauthorized`

#### Scenario: Refused WebSocket command
- **GIVEN** HA accepted the token but answers `trace/list` with an `unauthorized` command error
- **WHEN** the user runs `hactl traces`
- **THEN** it fails with `ha_error` saying an admin token is needed, not `unauthorized`

#### Scenario: Other admin-guarded features
- **WHEN** a log read, any `apply` write or a `watch --event` subscription outside the allowlist hits the same refusal
- **THEN** each fails with `ha_error` saying it needs an admin token
