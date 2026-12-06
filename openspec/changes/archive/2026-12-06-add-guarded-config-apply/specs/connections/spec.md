# Spec Delta

## ADDED Requirements

### Requirement: Config REST writes reuse the authorized HTTP transport
`GET`, `POST` and `DELETE` requests to `/api/config/<kind>/config/<id>` SHALL reuse the shared `src/ha.ts` HTTP transport (bearer header, `redirect: 'error'`, 10-second timeout, and source-aware 401/admin-refusal error mapping). A non-admin 401 after `GET /api/config` accepted the token SHALL fail with `ha_error`, not `unauthorized`.

#### Scenario: Non-admin config write refused
- **GIVEN** `GET /api/config` accepted the token and `POST /api/config/automation/config/evening_lights` returns HTTP 401
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.json`
- **THEN** it fails with `ha_error` saying an admin token is needed, not `unauthorized`
