# connections Specification

## Purpose

Defines how `hactl` reaches a context's Home Assistant instance over HTTP, WebSocket and SSH, and the stable errors a command raises when it cannot.

## Requirements

### Requirement: HTTP requests use the context's URL and token
HTTP requests to HA SHALL go only to the context's base URL and SHALL carry its token as a bearer token in the `Authorization` header. The endpoint path SHALL be appended to the normalized base, preserving a configured path prefix and removing trailing slashes first. Redirects SHALL NOT be followed. The token SHALL NOT appear in any URL, process argument list or output.

#### Scenario: Token sent as a header
- **GIVEN** `home-b` has a stored token
- **WHEN** a command sends a request to `home-b`
- **THEN** the request goes to `home-b`'s `url` with the token in the `Authorization` header, and no child process receives the token

### Requirement: Unreachable instance
A request that cannot complete because of DNS, connection, TLS or a 10-second timeout SHALL fail with `unreachable`, naming the URL and the cause. For JSON endpoints the deadline includes reading the body, and transport failures after the headers are also `unreachable`. For Supervisor and app log streams, the HTTP deadline applies only to headers; see the [logs specification](../logs/spec.md).

#### Scenario: Timeout
- **GIVEN** the context's URL does not answer within 10 seconds
- **WHEN** a command sends a request
- **THEN** it fails with `unreachable`, naming the URL and the timeout

### Requirement: Rejected token
An HTTP 401 response or a WebSocket `auth_invalid` answer SHALL fail with `unauthorized`, naming the context. The hint SHALL name `hactl ctx token-set <name>` for a stored token, and say that `HACTL_TOKEN` was rejected for a token from the environment. A refusal of a later request to a token HA otherwise accepts is an admin refusal, not a rejected token.

#### Scenario: Revoked token
- **GIVEN** `home-b`'s token was revoked in HA
- **WHEN** a command sends a request to `home-b`
- **THEN** it fails with `unauthorized`, and the hint says to store a new token with `hactl ctx token-set home-b`

#### Scenario: Revoked environment token
- **GIVEN** `HACTL_CONTEXT=home-b` and `HACTL_TOKEN` holds a revoked token
- **WHEN** a command sends a request to `home-b`
- **THEN** it fails with `unauthorized`, and the hint names `HACTL_TOKEN` and not `hactl ctx token-set`

#### Scenario: WebSocket token rejected
- **GIVEN** `home-b`'s token was revoked in HA
- **WHEN** a command reads over WebSocket
- **THEN** it fails with `unauthorized`, and the hint names `hactl ctx token-set home-b`

#### Scenario: Environment token rejected over WebSocket
- **GIVEN** `HACTL_CONTEXT=home-b` and `HACTL_TOKEN` holds a revoked token
- **WHEN** a command reads over WebSocket
- **THEN** it fails with `unauthorized`, and the hint names `HACTL_TOKEN`

### Requirement: Unexpected response
A refused redirect SHALL fail with `unreachable` and a hint to configure the final URL. Other non-2xx responses not covered by a command's specific authorization rule SHALL fail with `ha_error` naming the request and HTTP status. A successful response with invalid JSON or an unexpected body shape SHALL fail with `ha_error` naming the request and explaining that the response was not from the expected HA API; no HTTP status is required for this case.

#### Scenario: Server error
- **WHEN** HA answers a request with HTTP 500
- **THEN** it fails with `ha_error`, naming the path and status 500

#### Scenario: Not Home Assistant
- **GIVEN** the context's URL serves a page that is not HA's API
- **WHEN** a command requests `/api/config`
- **THEN** it fails with `ha_error`, saying the response is not what HA returns

### Requirement: SSH needs a configured target
A command that needs SSH SHALL fail with `ssh_not_configured` before any network call when the context has no `ssh`, with a hint naming `hactl ctx set <name> --ssh <target>`.

#### Scenario: No SSH target
- **GIVEN** `home-c` has no `ssh`
- **WHEN** a command that needs SSH runs against `home-c`
- **THEN** it fails with `ssh_not_configured`, and the hint names `hactl ctx set home-c --ssh <target>`

### Requirement: SSH is non-interactive
SSH calls SHALL use the context's `ssh` target with batch mode and strict host-key checking enabled, never prompt for a password, passphrase or host key, and time out after 10 seconds when connecting. Remote arguments built from context fields SHALL be quoted for the remote shell.

#### Scenario: Key not set up
- **GIVEN** the SSH target only accepts password login
- **WHEN** a command makes an SSH call
- **THEN** it fails without prompting

### Requirement: SSH failure
An SSH connection or login failure SHALL fail with `ssh_failed`, naming the target and the reason reported by `ssh`. When the host key is unknown or has changed, the hint SHALL say to verify and accept the key with `ssh <target>`; hactl never accepts it.

#### Scenario: Unknown host key
- **GIVEN** the SSH target's host key is not in `known_hosts`
- **WHEN** a command makes an SSH call
- **THEN** it fails with `ssh_failed`, and the hint says to connect once with `ssh <target>` to verify the key

#### Scenario: Missing ssh binary
- **GIVEN** `ssh` is not on `PATH`
- **WHEN** a command makes an SSH call
- **THEN** it fails with `ssh_failed`, naming the target and saying `ssh` was not found

### Requirement: WebSocket uses the context's URL and token
WebSocket connections SHALL go only to the normalized context base URL, using `ws` for `http` and `wss` for `https` and appending `/api/websocket` to any path prefix. They SHALL authenticate by sending the token in the auth message.

#### Scenario: Authenticate
- **GIVEN** `home-b` has url `https://ha.example` and a stored token
- **WHEN** a command reads over WebSocket
- **THEN** it connects to `wss://ha.example/api/websocket` and sends the token only in the auth message

### Requirement: WebSocket failures
A WebSocket that cannot connect or times out after 10 seconds SHALL fail with `unreachable`, naming the URL and cause (network/TLS error, refused upgrade HTTP status, or timeout). Rejected auth SHALL follow the rejected-token rule. A command returning `success: false` SHALL fail with `ha_error` naming the command and HA's message. Malformed envelopes (missing numeric ID or required fields) SHALL fail with `ha_error` naming the URL and any matched command.

#### Scenario: Command fails
- **WHEN** HA answers a WebSocket command with `success: false` and message `Unknown command`
- **THEN** it fails with `ha_error`, naming the command and `Unknown command`

### Requirement: WebSocket commands may carry parameters and subscribe to events
A command MAY send parameters with a WebSocket command and subscribe to HA's events. Both SHALL follow the same rules as any WebSocket use: only the context's `url`, the token only in the auth message, the 10-second timeout for each reply, and the same `unreachable`, `unauthorized` and `ha_error` mapping. A connection lost while waiting for events SHALL fail with `unreachable`.

#### Scenario: Subscribe, then call
- **GIVEN** `home-b` has a stored token
- **WHEN** a command subscribes to `state_changed` and sends `call_service` with parameters
- **THEN** both go over one connection to `home-b`'s `url`, and the command receives the events HA sends

### Requirement: Admin refusal
When HA refuses a request or subscription to a token it otherwise accepts — an HTTP 401 on a later request while `/api/config` accepts the token, or a WebSocket `unauthorized` command error — the command SHALL fail with `ha_error` saying it needs an admin user's token, not `unauthorized`.

#### Scenario: Non-admin check refusal
- **GIVEN** `GET /api/config` accepted the token and `POST /api/config/core/check_config` returns HTTP 401
- **WHEN** the user runs `hactl check`
- **THEN** it fails with `ha_error` saying an admin token is needed, not `unauthorized`

#### Scenario: Non-admin config write refused
- **GIVEN** `GET /api/config` accepted the token and `POST /api/config/automation/config/evening_lights` returns HTTP 401
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.json`
- **THEN** it fails with `ha_error` saying an admin token is needed, not `unauthorized`

#### Scenario: Refused WebSocket command
- **GIVEN** HA accepted the token but answers `trace/list` with an `unauthorized` command error
- **WHEN** the user runs `hactl traces`
- **THEN** it fails with `ha_error` saying an admin token is needed, not `unauthorized`

#### Scenario: Other admin-guarded features
- **WHEN** a log read, a dashboard save, a `watch --event` subscription outside the allowlist, a registry write, or an integration reload or delete hits the same refusal
- **THEN** each fails with `ha_error` saying it needs an admin token

### Requirement: Unanswered requests
A request that can legitimately take a while — a service call, template render, trace, logbook or history request, or an HTTP request that opts in — SHALL fail with `timeout`, not `unreachable`, when HA accepts it but does not answer within its deadline, with a hint to narrow the request where a window or filter exists. The deadline SHALL be 10 seconds by default; the configuration check allows 60 seconds, and `template` sends HA a 5-second render limit and waits 10 seconds for a result.

#### Scenario: Slow check timeout
- **GIVEN** `POST /api/config/core/check_config` does not answer within 60 seconds
- **WHEN** the user runs `hactl check`
- **THEN** it fails with `timeout`, not `unreachable`

#### Scenario: Silent render
- **GIVEN** HA accepted the token but does not answer a template
- **WHEN** the user runs `hactl template`
- **THEN** it fails with `timeout`

#### Scenario: Slow logbook or history
- **GIVEN** HA accepted the token but does not answer a logbook or history request within 10 seconds
- **WHEN** the user runs `hactl logbook`
- **THEN** it fails with `timeout`, not `unreachable`
