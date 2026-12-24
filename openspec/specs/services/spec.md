# services Specification

## Purpose

Discover and call Home Assistant services, preview targets and verify recovery after a restart.

## Requirements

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

### Requirement: Call a service and print changes
`hactl call <domain>.<service>` SHALL call the service on the active context and print the states HA reports as changed while handling the call, as a JSON array of `{ id, state, attributes }` sorted by `id`. Changes a device reports after HA answered are not included, which help SHALL say, pointing to `hactl watch --until`. It SHALL NOT use SSH or ask for confirmation.

#### Scenario: Turn on a light
- **GIVEN** `light.kitchen` is off and HA reports it on when the call returns
- **WHEN** running `hactl call light.turn_on --entity light.kitchen`
- **THEN** it prints `light.kitchen` with state `on` and its attributes

#### Scenario: Nothing reported
- **GIVEN** `light.kitchen` is already on
- **WHEN** running `hactl call light.turn_on --entity light.kitchen`
- **THEN** it prints `[]`

#### Scenario: Wait flag
- **WHEN** running `hactl call cover.open_cover --entity cover.garage --wait 10`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Call targets
`--entity`, `--area`, `--device`, `--floor` and `--label` SHALL be repeatable and become `entity_id`, `area_id`, `device_id`, `floor_id` and `label_id`, replacing those keys in `--data`, which SHALL be a JSON object. `--entity all` alone SHALL be sent as `all`. A target flag naming something that does not exist SHALL fail with `not_found` without calling; IDs inside `--data` are not checked.

#### Scenario: Targets and data
- **WHEN** running `hactl call light.turn_on --area kitchen --area hall --data '{"brightness": 128}'`
- **THEN** HA receives `area_id` `["kitchen", "hall"]` and `brightness` `128`

#### Scenario: Unknown target
- **WHEN** running `hactl call homeassistant.update_entity --entity sensor.nope`
- **THEN** it fails with `not_found` naming `sensor.nope`, and no service is called

### Requirement: Response data
For a service HA marks as requiring a response, `hactl call` SHALL request it and print the response data instead of changed states. `--response` SHALL do the same for a service whose response is optional, and fail with `ha_error` carrying HA's message for a service that returns none.

#### Scenario: Forecast
- **WHEN** running `hactl call weather.get_forecasts --entity weather.home --data '{"type": "daily"}'`
- **THEN** it prints the forecast response data

#### Scenario: Script
- **GIVEN** `script.report` returns data
- **WHEN** running `hactl call script.report --response`
- **THEN** it prints that data

### Requirement: Call failures
A service not given as `<domain>.<service>` SHALL fail with `usage_error` before connecting. A rejection with translation key `service_not_found` SHALL fail with `not_found`; any other rejection with `ha_error` carrying HA's message, hinting `hactl get service <id>` for code `invalid_format`. A call HA does not answer SHALL fail with `timeout`, saying it was sent and may still run; for `homeassistant.restart` the hint SHALL name `hactl restart`.

#### Scenario: Invalid field
- **WHEN** HA rejects `hactl call light.turn_on --data '{"bogus": 1}'` with code `invalid_format`
- **THEN** it fails with `ha_error` containing HA's message and a hint naming `hactl get service light.turn_on`

#### Scenario: Restart
- **GIVEN** HA does not answer `homeassistant.restart` within 10 seconds
- **WHEN** running `hactl call homeassistant.restart`
- **THEN** it fails with `timeout` and the hint names `hactl restart`

### Requirement: Call dry run
With `--dry-run`, `hactl call` SHALL NOT call the service and SHALL print `{ service, data, entities }` after the same checks as a live call, failing with `not_found` for a service HA does not list. `entities` SHALL hold the sorted targeted entity IDs: explicit ones, members of targeted groups and scenes, and entities of the service's domain (any domain for `homeassistant.*`) matched by `all` or an area, device, floor or label target.

#### Scenario: Preview an area
- **GIVEN** the area `kitchen` holds `light.ceiling` and `light.counter`
- **WHEN** running `hactl call light.turn_off --area kitchen --dry-run`
- **THEN** it prints `{ "service": "light.turn_off", "data": { "area_id": ["kitchen"] }, "entities": ["light.ceiling", "light.counter"] }` and no service is called

#### Scenario: Group members
- **GIVEN** `light.downstairs` is a group of `light.hall` and `light.porch`
- **WHEN** running `hactl call light.turn_on --entity light.downstairs --dry-run`
- **THEN** `entities` is `["light.downstairs", "light.hall", "light.porch"]`

### Requirement: Restart and wait
`hactl restart` SHALL call `homeassistant.restart`, wait for the connection to close, then reconnect until `get_config` reports `RUNNING`, and print `{ restarted: true, seconds, version }`. A `RUNNING` answer SHALL count only after the original connection closed. When HA answers the call with an error instead, it SHALL fail with `ha_error` carrying HA's message without waiting. It SHALL NOT use SSH or Supervisor.

#### Scenario: Successful restart
- **WHEN** running `hactl restart` and HA restarts within the timeout
- **THEN** it prints `restarted: true`, the seconds until HA ran again and the running version, and exits 0

#### Scenario: Invalid configuration
- **GIVEN** the configuration fails HA's check
- **WHEN** running `hactl restart`
- **THEN** it fails with `ha_error` holding HA's configuration error, and HA keeps running

### Requirement: Restart deadline
[CLI timeout](../cli/spec.md#requirement-timeout-durations) `--timeout <duration>` (default `5m`) SHALL bound the whole wait. When HA has not closed the connection or not reported `RUNNING` in time, the command SHALL fail with `timeout`, naming the last observed state and hinting at `hactl logs`. An invalid value SHALL fail with `usage_error` before connecting.

#### Scenario: HA does not come back
- **WHEN** HA stays unreachable until the timeout passes
- **THEN** it fails with `timeout` saying HA was last unreachable

### Requirement: Restart authentication
While `hactl restart` waits, [session renewal](../connections/spec.md#requirement-session-renewal) SHALL apply before each reconnect to the same context, retrying while HA cannot answer. A rejected token or login SHALL fail with `unauthorized` at once, saying the restart call was sent.

#### Scenario: Login expires during the restart
- **GIVEN** a browser login whose access token expires while HA is down
- **WHEN** HA answers again within the timeout
- **THEN** the token is renewed before reconnecting and the restart succeeds without a rejected login

#### Scenario: Token rejected after the restart
- **WHEN** HA rejects the token while `hactl restart` waits
- **THEN** it fails with `unauthorized` after that one attempt, saying the restart call was sent
