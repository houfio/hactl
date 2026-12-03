# Spec Delta

## MODIFIED Requirements

### Requirement: WebSocket commands may carry parameters and subscribe to events
A command MAY send parameters with a WebSocket command and subscribe to HA's events. Both SHALL follow the same rules as any WebSocket use: only the context's `url`, the token only in the auth message, the 10-second timeout for each reply, and the same `unreachable`, `unauthorized` and `ha_error` mapping, except that a service call or template without a reply SHALL fail with `timeout`. A connection lost while waiting for events SHALL fail with `unreachable`.

#### Scenario: Subscribe, then call
- **GIVEN** `home-b` has a stored token
- **WHEN** a command subscribes to `state_changed` and sends `call_service` with parameters
- **THEN** both go over one connection to `home-b`'s `url`, and the command receives the events HA sends

#### Scenario: Silent render
- **GIVEN** HA accepted the token but does not answer a template
- **WHEN** the user runs `hactl template`
- **THEN** it fails with `timeout`

### Requirement: Connection errors
Connection failures SHALL follow the same error shape as every other failure: non-zero exit, nothing on standard output, and a stable code (`unreachable`, `timeout`, `unauthorized`, `ha_error`, `ssh_not_configured`, `ssh_failed`) on standard error, with a hint only when the next step is not clear from the message. A followed log that is lost keeps the lines already printed on standard output.

#### Scenario: Error shape
- **WHEN** a command fails to reach HA
- **THEN** standard error starts with one of these codes, and standard output is empty
