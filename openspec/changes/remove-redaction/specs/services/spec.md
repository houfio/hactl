## MODIFIED Requirements

### Requirement: Optional response data
With `--response`, `hactl call` SHALL ask HA for the response data of a service whose response is optional and print it as JSON, unchanged, instead of the changed states. Using `--response` on a service that returns none SHALL fail with `ha_error` carrying HA's message.

#### Scenario: Script
- **GIVEN** `script.report` returns data
- **WHEN** the user runs `hactl call script.report --response`
- **THEN** it prints that data

#### Scenario: Response not supported
- **WHEN** the user runs `hactl call light.turn_on --entity light.kitchen --response`
- **THEN** it fails with `ha_error` carrying HA's message
