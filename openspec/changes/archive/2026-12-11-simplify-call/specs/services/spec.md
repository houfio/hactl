## ADDED Requirements

### Requirement: Call a service and print changes
`hactl call <domain>.<service>` SHALL call the service on the active context and print the states HA reports as changed while handling the call, as a JSON array of `{ id, state, attributes }` sorted by `id`. Changes a device reports after HA answered are not included, which help SHALL say, pointing to `hactl watch --until`. It SHALL NOT use SSH or ask for confirmation.

#### Scenario: Turn on a light
- **GIVEN** `light.kitchen` is off and HA reports it on when the call returns
- **WHEN** the user runs `hactl call light.turn_on --entity light.kitchen`
- **THEN** it prints `light.kitchen` with state `on` and its attributes

#### Scenario: Nothing reported
- **GIVEN** `light.kitchen` is already on
- **WHEN** the user runs `hactl call light.turn_on --entity light.kitchen`
- **THEN** it prints `[]`

#### Scenario: Wait flag
- **WHEN** the user runs `hactl call cover.open_cover --entity cover.garage --wait 10`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Call targets
`--entity`, `--area`, `--device`, `--floor` and `--label` SHALL be repeatable and become `entity_id`, `area_id`, `device_id`, `floor_id` and `label_id`, replacing those keys in `--data`, which SHALL be a JSON object. `--entity all` alone SHALL be sent as `all`. A target flag naming something that does not exist SHALL fail with `not_found` without calling; IDs inside `--data` are not checked.

#### Scenario: Targets and data
- **WHEN** the user runs `hactl call light.turn_on --area kitchen --area hall --data '{"brightness": 128}'`
- **THEN** HA receives `area_id` `["kitchen", "hall"]` and `brightness` `128`

#### Scenario: Unknown target
- **WHEN** the user runs `hactl call homeassistant.update_entity --entity sensor.nope`
- **THEN** it fails with `not_found` naming `sensor.nope`, and no service is called

### Requirement: Response data
For a service HA marks as requiring a response, `hactl call` SHALL request it and print the response data instead of changed states. `--response` SHALL do the same for a service whose response is optional, and fail with `ha_error` carrying HA's message for a service that returns none.

#### Scenario: Forecast
- **WHEN** the user runs `hactl call weather.get_forecasts --entity weather.home --data '{"type": "daily"}'`
- **THEN** it prints the forecast response data

#### Scenario: Script
- **GIVEN** `script.report` returns data
- **WHEN** the user runs `hactl call script.report --response`
- **THEN** it prints that data

### Requirement: Call failures
A service not given as `<domain>.<service>` SHALL fail with `usage_error` before connecting. A rejection with translation key `service_not_found` SHALL fail with `not_found`; any other rejection with `ha_error` carrying HA's message, hinting `hactl get services <id>` for code `invalid_format`. A call HA does not answer SHALL fail with `timeout`, saying it was sent and may still run; for `homeassistant.restart` the hint SHALL name `hactl restart`.

#### Scenario: Invalid field
- **WHEN** HA rejects `hactl call light.turn_on --data '{"bogus": 1}'` with code `invalid_format`
- **THEN** it fails with `ha_error` containing HA's message and a hint naming `hactl get services light.turn_on`

#### Scenario: Restart
- **GIVEN** HA does not answer `homeassistant.restart` within 10 seconds
- **WHEN** the user runs `hactl call homeassistant.restart`
- **THEN** it fails with `timeout` and the hint names `hactl restart`

### Requirement: Call dry run
With `--dry-run`, `hactl call` SHALL NOT call the service and SHALL print `{ service, data, entities }` after the same checks as a live call, failing with `not_found` for a service HA does not list. `entities` SHALL hold the sorted targeted entity IDs: explicit ones, members of targeted groups and scenes, and entities of the service's domain (any domain for `homeassistant.*`) matched by `all` or an area, device, floor or label target.

#### Scenario: Preview an area
- **GIVEN** the area `kitchen` holds `light.ceiling` and `light.counter`
- **WHEN** the user runs `hactl call light.turn_off --area kitchen --dry-run`
- **THEN** it prints `{ "service": "light.turn_off", "data": { "area_id": ["kitchen"] }, "entities": ["light.ceiling", "light.counter"] }` and no service is called

#### Scenario: Group members
- **GIVEN** `light.downstairs` is a group of `light.hall` and `light.porch`
- **WHEN** the user runs `hactl call light.turn_on --entity light.downstairs --dry-run`
- **THEN** `entities` is `["light.downstairs", "light.hall", "light.porch"]`

## REMOVED Requirements

### Requirement: Call a service
**Reason**: Restated as "Call a service and print changes" using HA's own changed-state list.
**Migration**: None.

### Requirement: Changed attributes
**Reason**: Output now holds the attributes HA reports; hactl no longer diffs states.
**Migration**: None.

### Requirement: Which changes are printed
**Reason**: hactl no longer tracks changes itself; HA reports them.
**Migration**: Use `hactl watch --until` to wait for a device's later change.

### Requirement: Waiting for changes
**Reason**: `--wait` is removed.
**Migration**: Use `hactl watch --entity <id> --until <state> --timeout <duration>`.

### Requirement: Targets and data
**Reason**: Merged into "Call targets".
**Migration**: None.

### Requirement: Unknown targets
**Reason**: Merged into "Call targets".
**Migration**: None.

### Requirement: Optional response data
**Reason**: Merged into "Response data".
**Migration**: None.

### Requirement: Services that require a response
**Reason**: Merged into "Response data".
**Migration**: None.

### Requirement: Service id
**Reason**: Merged into "Call failures".
**Migration**: None.

### Requirement: Rejected calls
**Reason**: Merged into "Call failures".
**Migration**: None.

### Requirement: Calls without an answer
**Reason**: Merged into "Call failures".
**Migration**: None.

### Requirement: Dry run
**Reason**: Merged into "Call dry run".
**Migration**: None.

### Requirement: Dry run output
**Reason**: Merged into "Call dry run".
**Migration**: None.

### Requirement: Service list bounds and counts
**Reason**: Covered by `resources` "Bounded lists and counts", which applies to every `get` list.
**Migration**: None.
