# Spec Delta

## ADDED Requirements

### Requirement: Services that require a response
`hactl call` SHALL NOT run a service that requires a response, with or without `--response`. It SHALL fail with `usage_error` and a hint naming `hactl query <id>`.

#### Scenario: Forecast
- **WHEN** the user runs `hactl call weather.get_forecasts --entity weather.home --data '{"type": "daily"}' --response`
- **THEN** it fails with `usage_error` and a hint naming `hactl query weather.get_forecasts`, and the service is not called

### Requirement: Optional response data
With `--response`, `hactl call` SHALL ask HA for the response data of a service whose response is optional and print it as JSON, unchanged apart from redacted credentials, instead of the changed states. Using `--response` on a service that returns none SHALL fail with `ha_error` carrying HA's message.

#### Scenario: Script
- **GIVEN** `script.report` returns data
- **WHEN** the user runs `hactl call script.report --response`
- **THEN** it prints that data

#### Scenario: Response not supported
- **WHEN** the user runs `hactl call light.turn_on --entity light.kitchen --response`
- **THEN** it fails with `ha_error` carrying HA's message

## MODIFIED Requirements

### Requirement: Waiting for changes
After HA answers, `hactl call` SHALL wait `--wait` seconds for changes, 2 by default, then print; changes SHALL NOT end the wait early. `--wait` has no maximum. `--wait 0` SHALL not wait. A `--wait` that is not a number of at least 0, or is combined with `--response`, fails with `usage_error`.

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

## REMOVED Requirements

### Requirement: Response data
**Reason**: `call` no longer returns data for services that require a response; `Optional response data` covers the rest.
**Migration**: Run those services with `hactl query`.
