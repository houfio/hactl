## MODIFIED Requirements

### Requirement: Services that require a response
When HA marks a service as requiring a response, `hactl call` SHALL ask for the response and print it as with `--response`, with or without that flag. Combined with `--wait`, such a call SHALL fail with `usage_error` before calling the service.

#### Scenario: Forecast
- **WHEN** the user runs `hactl call weather.get_forecasts --entity weather.home --data '{"type": "daily"}'`
- **THEN** it prints the forecast response data

#### Scenario: Wait on a response-only service
- **WHEN** the user runs `hactl call weather.get_forecasts --entity weather.home --wait 5`
- **THEN** it fails with `usage_error` and the service is not called
