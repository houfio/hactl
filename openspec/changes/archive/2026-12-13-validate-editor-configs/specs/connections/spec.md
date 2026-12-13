## MODIFIED Requirements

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
