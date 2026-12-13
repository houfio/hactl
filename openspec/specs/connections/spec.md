# connections Specification

## Purpose

Defines how `hactl` reaches a context's Home Assistant instance over HTTP, WebSocket and SSH, and the stable errors a command raises when it cannot.

## Requirements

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

### Requirement: Unanswered requests
A request that can legitimately take a while — a service call, template render, trace, logbook or history request, or an HTTP request that opts in — SHALL fail with `timeout`, not `unreachable`, when HA accepts it but does not answer within its deadline, with a hint to narrow the request where a window or filter exists. The deadline SHALL be 10 seconds by default and 60 seconds for the configuration check.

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
A DNS, connection or TLS failure, a refused redirect (hinting to configure the final URL), a connection lost while waiting, or no answer within 10 seconds SHALL fail with `unreachable` naming the URL and cause. A non-2xx HTTP status, a WebSocket `success: false`, or a body that is not what HA's API returns SHALL fail with `ha_error` naming the request and HA's status or message. A non-2xx HTTP response whose JSON body has a `message` SHALL include that message after the status.

#### Scenario: Timeout
- **GIVEN** the context's URL does not answer within 10 seconds
- **WHEN** a command sends a request
- **THEN** it fails with `unreachable`, naming the URL and the timeout

#### Scenario: Not Home Assistant
- **GIVEN** the context's URL serves a page that is not HA's API
- **WHEN** a command requests `/api/config`
- **THEN** it fails with `ha_error`, saying the response is not what HA returns

#### Scenario: Refusal with HA's message
- **GIVEN** `POST /api/config/scene/config/movie_night` returns HTTP 400 with `{"message": "Message malformed: required key not provided @ data['entities']"}`
- **WHEN** a command sends that request
- **THEN** it fails with `ha_error` naming the request, `HTTP 400` and HA's message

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
