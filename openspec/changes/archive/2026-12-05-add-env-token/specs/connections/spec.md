# Spec Delta

## MODIFIED Requirements

### Requirement: Rejected token
An HTTP 401 response SHALL fail with `unauthorized`, naming the context. The hint SHALL name `hactl ctx token-set <name>` for a stored token, and say that `HACTL_TOKEN` was rejected for a token from the environment. A log refused to a token HA otherwise accepts is not a rejected token; see the `logs` capability.

#### Scenario: Revoked token
- **GIVEN** `home-b`'s token was revoked in HA
- **WHEN** a command sends a request to `home-b`
- **THEN** it fails with `unauthorized`, and the hint says to store a new token with `hactl ctx token-set home-b`

#### Scenario: Revoked environment token
- **GIVEN** `HACTL_CONTEXT=home-b` and `HACTL_TOKEN` holds a revoked token
- **WHEN** a command sends a request to `home-b`
- **THEN** it fails with `unauthorized`, and the hint names `HACTL_TOKEN` and not `hactl ctx token-set`

### Requirement: WebSocket failures
A WebSocket that cannot connect, or does not answer within 10 seconds, SHALL fail with `unreachable`, naming the URL and the cause: the network or TLS error, the HTTP status of a refused upgrade, or the timeout. A rejected auth message SHALL fail with `unauthorized`, with the same hint as a rejected HTTP token. A valid command failure with `success: false` SHALL report `ha_error` naming the command and HA's error message. A malformed envelope, including a result, event or pong missing its numeric ID or required fields, SHALL fail the connection with `ha_error` naming the URL and, if its ID identifies a command or subscription, the command.

#### Scenario: Token rejected
- **GIVEN** `home-b`'s token was revoked in HA
- **WHEN** a command reads over WebSocket
- **THEN** it fails with `unauthorized`, and the hint names `hactl ctx token-set home-b`

#### Scenario: Environment token rejected
- **GIVEN** `HACTL_CONTEXT=home-b` and `HACTL_TOKEN` holds a revoked token
- **WHEN** a command reads over WebSocket
- **THEN** it fails with `unauthorized`, and the hint names `HACTL_TOKEN`

#### Scenario: Command fails
- **WHEN** HA answers a WebSocket command with `success: false` and message `Unknown command`
- **THEN** it fails with `ha_error`, naming the command and `Unknown command`
