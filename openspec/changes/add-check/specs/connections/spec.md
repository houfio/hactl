# Spec Delta

## MODIFIED Requirements

### Requirement: Rejected token
An HTTP 401 response SHALL fail with `unauthorized`, naming the context, with a hint naming `hactl ctx token-set <name>`. A log or configuration check refused to a token HA otherwise accepts is not a rejected token; see the `logs` and `config-checks` capabilities.

#### Scenario: Revoked token
- **GIVEN** `home-b`'s token was revoked in HA
- **WHEN** a command sends a request to `home-b`
- **THEN** it fails with `unauthorized`, and the hint says to store a new token with `hactl ctx token-set home-b`
