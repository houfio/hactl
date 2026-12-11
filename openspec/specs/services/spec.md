# services Specification

## Purpose

Lets a person or script call Home Assistant services, and discover which services exist and which fields they take.

## Requirements

### Requirement: Call a service
`hactl call <domain>.<service>` SHALL call that service on the active context and print the states it changed as a JSON array of `{ id, state, attributes }`, sorted by `id`, each with its latest state seen. When no change is seen in time it SHALL print `[]`, which does not prove nothing changed. With `--response`, the output is the response data instead, and with `--dry-run` what the call would target. It SHALL NOT use SSH or ask for confirmation.

#### Scenario: Turn on a light
- **GIVEN** `light.kitchen` is off
- **WHEN** the user runs `hactl call light.turn_on --entity light.kitchen`
- **THEN** it prints `[{ "id": "light.kitchen", "state": "on" }]`

#### Scenario: Missing token
- **GIVEN** the active context has no token
- **WHEN** the user runs `hactl call light.turn_on`
- **THEN** it fails with `token_missing` and opens no connection

### Requirement: Changed attributes
In the printed changes, `attributes` SHALL hold only those that differ between the first and last state seen, a removed one being `null`, and SHALL be left out when none differ.

#### Scenario: Attribute change
- **GIVEN** `light.kitchen` is on with `brightness` 200
- **WHEN** the user runs `hactl call light.turn_on --entity light.kitchen --data '{"brightness": 50}'`
- **THEN** it prints the light with `attributes` holding `brightness` 50

### Requirement: Service id
The service SHALL be given as `<domain>.<service>`. Anything else fails with `usage_error`. A live call SHALL let HA reject services absent from the service list. A rejection with translation key `service_not_found` SHALL fail with `not_found` naming the service.

#### Scenario: Malformed id
- **WHEN** the user runs `hactl call turn_on`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: Unknown service
- **WHEN** the user runs `hactl call light.nope` and HA rejects it with translation key `service_not_found`
- **THEN** it fails with `not_found` naming `light.nope`, and standard output is empty

### Requirement: Targets and data
`--entity`, `--area`, `--device`, `--floor` and `--label` SHALL be repeatable and take ids as printed by `hactl get`; they become the call's `entity_id`, `area_id`, `device_id`, `floor_id` and `label_id`. `--data` SHALL be a JSON object holding the service's other fields. A target flag SHALL replace the same key in `--data`. `--data` that is not a JSON object fails with `usage_error`. `--entity all` on its own SHALL be sent as `all`, which HA reads as every entity of the service's domain.

#### Scenario: Targets and data
- **WHEN** the user runs `hactl call light.turn_on --area kitchen --area hall --data '{"brightness": 128}'`
- **THEN** HA receives `area_id` `["kitchen", "hall"]` and `brightness` `128`

#### Scenario: Every entity
- **WHEN** the user runs `hactl call light.turn_off --entity all`
- **THEN** HA receives `entity_id` `"all"`

#### Scenario: Data is not an object
- **WHEN** the user runs `hactl call light.turn_on --data '[1]'`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: Flag wins over data
- **WHEN** the user runs `hactl call light.turn_on --entity light.a --data '{"entity_id": "light.b"}'`
- **THEN** HA receives `entity_id` `["light.a"]`

#### Scenario: Floor and label
- **WHEN** the user runs `hactl call light.turn_off --floor ground --label night`
- **THEN** HA receives `floor_id` `["ground"]` and `label_id` `["night"]`

### Requirement: Unknown targets
A target flag naming an entity, area, device, floor or label that does not exist SHALL fail with `not_found` naming it, without calling the service; a disabled entity exists. Ids in `--data` are not checked.

#### Scenario: Unknown target
- **WHEN** the user runs `hactl call homeassistant.update_entity --entity sensor.nope`
- **THEN** it fails with `not_found` naming `sensor.nope`, and no service is called

#### Scenario: Unknown floor
- **WHEN** the user runs `hactl call light.turn_off --floor nope`
- **THEN** it fails with `not_found` naming `nope`, and no service is called

### Requirement: Which changes are printed
A change SHALL count if HA attributes it to this call or it affects a targeted entity; removed states (null new state) SHALL be ignored. With a positive wait, targeted entities include explicit IDs, members of targeted groups/scenes (any domain), and entities matched by `all` or an area, device, floor, or label target in the service's domain (any domain for `homeassistant.*`). With `--wait 0`, live calls SHALL match only explicit IDs and attributed events; dry runs still expand targets.

#### Scenario: Device reports after HA replies
- **GIVEN** the light reports `on` 200 ms after HA answers the call
- **WHEN** the user runs `hactl call light.turn_on --area kitchen`
- **THEN** it prints that light with state `on`

#### Scenario: Unrelated change
- **WHEN** an entity that is not targeted changes during the call for another reason
- **THEN** it is not printed

#### Scenario: Late change in a targeted area
- **GIVEN** `cover.garage` is in the area `garage` and reports 8 seconds after HA answers, no longer attributed to the call
- **WHEN** the user runs `hactl call cover.open_cover --area garage --wait 10`
- **THEN** it prints the cover's change

#### Scenario: Late member of a scene
- **GIVEN** `scene.evening` lists `light.hall`, which reports 8 seconds after HA answers, no longer attributed to the call
- **WHEN** the user runs `hactl call scene.turn_on --entity scene.evening --wait 10`
- **THEN** it prints the change of `light.hall`

#### Scenario: Other domain in a targeted area
- **WHEN** a media player in `kitchen` changes on its own during `hactl call light.turn_on --area kitchen`
- **THEN** it is not printed

#### Scenario: Nothing changed
- **GIVEN** `light.kitchen` is already on
- **WHEN** the user runs `hactl call light.turn_on --entity light.kitchen`
- **THEN** it prints `[]`

### Requirement: Waiting for changes
After HA answers, `hactl call` SHALL wait `--wait` seconds for changes, 2 by default, then print; changes SHALL NOT end the wait early. `--wait` is capped at the runtime timer limit (~24.9 days). `--wait 0` SHALL not wait. A `--wait` that is not a number of at least 0, or is combined with `--response` or `--dry-run`, fails with `usage_error`.

#### Scenario: Slow device
- **GIVEN** a cover reports its change 4 seconds after HA answers
- **WHEN** the user runs `hactl call cover.open_cover --entity cover.garage --wait 10`
- **THEN** it prints the cover's change

#### Scenario: Fast and slow device
- **GIVEN** one light reports 1 second after HA answers and another 8 seconds after
- **WHEN** the user runs `hactl call light.turn_on --area hall --wait 10`
- **THEN** it prints both lights

#### Scenario: No waiting
- **WHEN** the user runs `hactl call light.turn_on --entity light.kitchen --wait 0`
- **THEN** it returns as soon as HA answers, printing only the changes seen by then

#### Scenario: Nothing to wait with a response
- **WHEN** the user runs `hactl call script.report --response --wait 5`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Rejected calls
Unless the rejection maps to `not_found` under "Service id", a call rejected by HA SHALL fail with `ha_error` carrying HA's message. A rejection with HA code `invalid_format` SHALL include a hint naming `hactl get services <id>`.

#### Scenario: Invalid field
- **WHEN** HA rejects `hactl call light.turn_on --data '{"bogus": 1}'` with code `invalid_format` and message `not a valid option at 'bogus'`
- **THEN** it fails with `ha_error` containing that message and a hint naming `hactl get services light.turn_on`, and standard output is empty

### Requirement: Calls without an answer
When HA does not answer a sent call, the command SHALL fail with `timeout`, saying the call was sent, with a hint that it may still be running or have succeeded. For `homeassistant.restart`, the hint SHALL name `hactl restart`.

#### Scenario: Restart
- **GIVEN** HA does not answer `homeassistant.restart` within 10 seconds
- **WHEN** the user runs `hactl call homeassistant.restart`
- **THEN** it fails with `timeout` and the hint names `hactl restart`

### Requirement: Optional response data
With `--response`, `hactl call` SHALL ask HA for the response data of a service whose response is optional and print it as JSON, unchanged, instead of the changed states. Using `--response` on a service that returns none SHALL fail with `ha_error` carrying HA's message.

#### Scenario: Script
- **GIVEN** `script.report` returns data
- **WHEN** the user runs `hactl call script.report --response`
- **THEN** it prints that data

#### Scenario: Response not supported
- **WHEN** the user runs `hactl call light.turn_on --entity light.kitchen --response`
- **THEN** it fails with `ha_error` carrying HA's message

### Requirement: Services that require a response
When HA marks a service as requiring a response, `hactl call` SHALL ask for the response and print it as with `--response`, with or without that flag. Combined with `--wait`, such a call SHALL fail with `usage_error` before calling the service.

#### Scenario: Forecast
- **WHEN** the user runs `hactl call weather.get_forecasts --entity weather.home --data '{"type": "daily"}'`
- **THEN** it prints the forecast response data

#### Scenario: Wait on a response-only service
- **WHEN** the user runs `hactl call weather.get_forecasts --entity weather.home --wait 5`
- **THEN** it fails with `usage_error` and the service is not called

### Requirement: Dry run
With `--dry-run`, `hactl call` SHALL NOT call the service or subscribe to events. It SHALL apply the same target and response-requirement checks as a live call. Unlike a live call, it SHALL fail with `not_found` when HA's list does not include the service. Combined with `--wait` or `--response`, it fails with `usage_error` and opens no connection.

#### Scenario: Unknown service in a dry run
- **WHEN** the user runs `hactl call light.nope --dry-run`
- **THEN** it fails with `not_found` naming `light.nope`

#### Scenario: Dry run with a wait
- **WHEN** the user runs `hactl call light.turn_on --entity light.kitchen --dry-run --wait 5`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Dry run output
A dry run SHALL print `{ service, data, entities }`: the service id, the service data that would be sent, and the sorted ids of the entities targeted as under "Which changes are printed", members of groups and scenes included. `data` SHALL be left out when empty, and `entities` SHALL be `[]` when no entity is targeted.

#### Scenario: Preview an area
- **GIVEN** the area `kitchen` holds `light.ceiling` and `light.counter`
- **WHEN** the user runs `hactl call light.turn_off --area kitchen --dry-run`
- **THEN** it prints `{ "service": "light.turn_off", "data": { "area_id": ["kitchen"] }, "entities": ["light.ceiling", "light.counter"] }` and no service is called

#### Scenario: Preview every entity
- **WHEN** the user runs `hactl call light.turn_off --entity all --dry-run`
- **THEN** `data` holds `entity_id` `"all"` and `entities` lists every `light.*` entity

#### Scenario: Group members
- **GIVEN** `light.downstairs` is a group of `light.hall` and `light.porch`
- **WHEN** the user runs `hactl call light.turn_on --entity light.downstairs --dry-run`
- **THEN** `entities` is `["light.downstairs", "light.hall", "light.porch"]`

#### Scenario: Nothing targeted
- **WHEN** the user runs `hactl call homeassistant.restart --dry-run`
- **THEN** it prints `{ "service": "homeassistant.restart", "entities": [] }` and HA does not restart

### Requirement: List services
`hactl get services` SHALL print a JSON array of `{ id, name, description }` for every service, `id` being `<domain>.<service>`, sorted by `id`. `--domain` SHALL keep only that domain. Names and descriptions HA lists no text for SHALL be taken from its English translations, for services and fields alike, when HA offers them. Absent fields SHALL be left out, never `null`.

#### Scenario: One domain
- **WHEN** the user runs `hactl get services --domain light`
- **THEN** it prints only `light.*` services, such as `light.turn_on`

#### Scenario: Context without SSH
- **GIVEN** the active context has no `ssh`
- **WHEN** the user runs `hactl get services`
- **THEN** it succeeds without any SSH call

### Requirement: One service in full
`hactl get services <id>` SHALL print one object that adds `target: true` when the service accepts targets, `response` (`"optional"` or `"required"`) when it returns response data, and `fields`. An unknown id fails with `not_found`; when the id is a domain, a hint SHALL name `--domain`.

#### Scenario: Fields of a service
- **GIVEN** `light.turn_on` has a field `brightness`
- **WHEN** the user runs `hactl get services light.turn_on`
- **THEN** it prints `light.turn_on` with `target: true` and a `fields` entry whose `id` is `brightness`

#### Scenario: Service that requires a response
- **WHEN** the user runs `hactl get services weather.get_forecasts`
- **THEN** it prints `response` as `"required"`

#### Scenario: Domain as id
- **WHEN** the user runs `hactl get services light`
- **THEN** it fails with `not_found` and a hint naming `--domain light`

#### Scenario: Unknown service
- **WHEN** the user runs `hactl get services light.nope`
- **THEN** it fails with `not_found` naming `light.nope`

### Requirement: Service fields
`fields` SHALL be an array of `{ id, name, description, required, example, selector }`, sorted by `id`, with absent fields left out. Fields that HA groups in a section SHALL be listed like any other, and the section itself SHALL NOT appear.

#### Scenario: Field in a section
- **GIVEN** HA lists `flash` of `light.turn_on` inside the section `advanced_fields`
- **WHEN** the user runs `hactl get services light.turn_on`
- **THEN** `fields` has an entry `flash` and none called `advanced_fields`

### Requirement: Service list bounds and counts
`hactl get services` SHALL follow the shared [Bounded lists and counts](../resources/spec.md#requirement-bounded-lists-and-counts) requirement for `--limit` and `--count`.

#### Scenario: Count services in a domain
- **WHEN** the user runs `hactl get services --domain light --count`
- **THEN** it prints `{ "count": <n> }` for the `light` domain
