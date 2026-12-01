# Spec Delta

## ADDED Requirements

### Requirement: WebSocket uses the context's URL and token
WebSocket connections SHALL go only to the context's `url`, with `http` replaced by `ws` and `/api/websocket` appended, and SHALL authenticate by sending the token in the auth message. The token SHALL NOT appear in any URL, process argument list or output.

#### Scenario: Authenticate
- **GIVEN** `home-b` has url `https://ha.example` and a stored token
- **WHEN** a command reads over WebSocket
- **THEN** it connects to `wss://ha.example/api/websocket` and sends the token only in the auth message

### Requirement: WebSocket failures
A WebSocket that cannot connect, or does not answer within 10 seconds, SHALL fail with `unreachable`. A rejected auth message SHALL fail with `unauthorized`, with a hint naming `hactl ctx token-set <name>`. A command answered with `success: false`, or a message that does not match the expected shape, SHALL fail with `ha_error`, naming the command and HA's error message.

#### Scenario: Token rejected
- **GIVEN** `home-b`'s token was revoked in HA
- **WHEN** a command reads over WebSocket
- **THEN** it fails with `unauthorized`, and the hint names `hactl ctx token-set home-b`

#### Scenario: Command fails
- **WHEN** HA answers a WebSocket command with `success: false` and message `Unknown command`
- **THEN** it fails with `ha_error`, naming the command and `Unknown command`
