# Spec Delta

## ADDED Requirements

### Requirement: Configuration check timeout and admin refusal
`POST /api/config/core/check_config` is an exception to the 10-second `unreachable` HTTP rule: it SHALL allow up to 60 seconds and fail with `timeout` if unanswered. An HTTP 401 on the check after `GET /api/config` accepted the token is an admin-permission refusal (`ha_error`), not a rejected token (`unauthorized`).

#### Scenario: Non-admin check refusal
- **GIVEN** `GET /api/config` accepted the token and `POST /api/config/core/check_config` returns HTTP 401
- **WHEN** the user runs `hactl check`
- **THEN** it fails with `ha_error` saying an admin token is needed, not `unauthorized`

#### Scenario: Slow check timeout
- **GIVEN** `POST /api/config/core/check_config` does not answer within 60 seconds
- **WHEN** the user runs `hactl check`
- **THEN** it fails with `timeout`, not `unreachable`
