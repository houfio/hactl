# Spec Delta

## ADDED Requirements

### Requirement: HTTP requests may carry a JSON body
A command MAY send an HTTP `POST` with a JSON body. It SHALL follow the same rules as any HTTP request: only the context's `url`, the token only in the `Authorization` header, the 10-second timeout, and the same `unreachable`, `unauthorized` and `ha_error` mapping.

#### Scenario: POST with a body
- **GIVEN** `home-b` has a stored token
- **WHEN** a command posts `{"entity_id": "light.kitchen"}` to `/api/services/light/turn_on`
- **THEN** the request goes to `home-b`'s `url` with the token in the `Authorization` header and the JSON as its body, and no child process receives the token
