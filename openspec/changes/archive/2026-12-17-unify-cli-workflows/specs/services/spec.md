## MODIFIED Requirements

### Requirement: List services
`hactl get service` SHALL print a JSON array of `{ id, name, description }` for every service, `id` being `<domain>.<service>`, sorted by `id`. `--domain` SHALL keep only that domain. Names and descriptions HA lists no text for SHALL be taken from its English translations, for services and fields alike, when HA offers them. Absent fields SHALL be left out, never `null`.

#### Scenario: One domain
- **WHEN** running `hactl get service --domain light`
- **THEN** it prints only `light.*` services, such as `light.turn_on`

#### Scenario: Context without SSH
- **GIVEN** the active context has no `ssh`
- **WHEN** running `hactl get service`
- **THEN** it succeeds without any SSH call

### Requirement: One service in full
`hactl get service <id>` SHALL print one object that adds `target: true` when the service accepts targets, `response` (`"optional"` or `"required"`) when it returns response data, and `fields`. An unknown id fails with `not_found`; when the id is a domain, a hint SHALL name `--domain`.

#### Scenario: Fields of a service
- **GIVEN** `light.turn_on` has a field `brightness`
- **WHEN** running `hactl get service light.turn_on`
- **THEN** it prints `light.turn_on` with `target: true` and a `fields` entry whose `id` is `brightness`

#### Scenario: Service that requires a response
- **WHEN** running `hactl get service weather.get_forecasts`
- **THEN** it prints `response` as `"required"`

#### Scenario: Domain as id
- **WHEN** running `hactl get service light`
- **THEN** it fails with `not_found` and a hint naming `--domain light`

#### Scenario: Unknown service
- **WHEN** running `hactl get service light.nope`
- **THEN** it fails with `not_found` naming `light.nope`

### Requirement: Service fields
`fields` SHALL be an array of `{ id, name, description, required, example, selector }`, sorted by `id`, with absent fields left out. Fields that HA groups in a section SHALL be listed like any other, and the section itself SHALL NOT appear.

#### Scenario: Field in a section
- **GIVEN** HA lists `flash` of `light.turn_on` inside the section `advanced_fields`
- **WHEN** running `hactl get service light.turn_on`
- **THEN** `fields` has an entry `flash` and none called `advanced_fields`

### Requirement: Call failures
A service not given as `<domain>.<service>` SHALL fail with `usage_error` before connecting. A rejection with translation key `service_not_found` SHALL fail with `not_found`; any other rejection with `ha_error` carrying HA's message, hinting `hactl get service <id>` for code `invalid_format`. A call HA does not answer SHALL fail with `timeout`, saying it was sent and may still run; for `homeassistant.restart` the hint SHALL name `hactl restart`.

#### Scenario: Invalid field
- **WHEN** HA rejects `hactl call light.turn_on --data '{"bogus": 1}'` with code `invalid_format`
- **THEN** it fails with `ha_error` containing HA's message and a hint naming `hactl get service light.turn_on`

#### Scenario: Restart
- **GIVEN** HA does not answer `homeassistant.restart` within 10 seconds
- **WHEN** running `hactl call homeassistant.restart`
- **THEN** it fails with `timeout` and the hint names `hactl restart`

### Requirement: Restart deadline
[CLI timeout](../cli/spec.md#requirement-timeout-durations) `--timeout <duration>` (default `5m`) SHALL bound the whole wait. When HA has not closed the connection or not reported `RUNNING` in time, the command SHALL fail with `timeout`, naming the last observed state and hinting at `hactl logs`. An invalid value SHALL fail with `usage_error` before connecting.

#### Scenario: HA does not come back
- **WHEN** HA stays unreachable until the timeout passes
- **THEN** it fails with `timeout` saying HA was last unreachable
