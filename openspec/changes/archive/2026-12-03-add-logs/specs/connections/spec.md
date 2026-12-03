# Spec Delta

## MODIFIED Requirements

### Requirement: Rejected token
An HTTP 401 response SHALL fail with `unauthorized`, naming the context, with a hint naming `hactl ctx token-set <name>`. A log refused to a token HA otherwise accepts is not a rejected token; see the `logs` capability.

#### Scenario: Revoked token
- **GIVEN** `home-b`'s token was revoked in HA
- **WHEN** a command sends a request to `home-b`
- **THEN** it fails with `unauthorized`, and the hint says to store a new token with `hactl ctx token-set home-b`

### Requirement: Connection errors
Connection failures SHALL follow the same error shape as every other failure: non-zero exit, nothing on standard output, and a stable code (`unreachable`, `unauthorized`, `ha_error`, `ssh_not_configured`, `ssh_failed`) on standard error, with a hint only when the next step is not clear from the message. A followed log that is lost keeps the lines already printed on standard output.

#### Scenario: Error shape
- **WHEN** a command fails to reach HA
- **THEN** standard error starts with one of these codes, and standard output is empty
