# queries Specification

## Purpose

Lets a person or script read data that Home Assistant offers only through services, with a command that can be allowed without allowing changes.

## Requirements

### Requirement: Query a service
`hactl query <domain>.<service>` SHALL call that service on the active context, asking for its response, and print the response data as JSON, unchanged apart from redacted credentials. It SHALL NOT use SSH or ask for confirmation.

#### Scenario: Forecast
- **WHEN** the user runs `hactl query weather.get_forecasts --entity weather.home --data '{"type": "daily"}'`
- **THEN** it prints an object keyed by `weather.home` holding its `forecast`

### Requirement: Only services that require a response
`hactl query` SHALL call a service only when HA says it requires a response. For any other service it SHALL fail with `usage_error` and a hint naming `hactl call`, without calling it. An unknown service SHALL fail with `not_found`. When HA's service list cannot be read, no service SHALL be called.

#### Scenario: Action
- **WHEN** the user runs `hactl query light.turn_off --entity all`
- **THEN** it fails with `usage_error`, and no service is called

#### Scenario: Optional response
- **GIVEN** `script.report` has an optional response
- **WHEN** the user runs `hactl query script.report`
- **THEN** it fails with `usage_error` and a hint naming `hactl call`, and no service is called

#### Scenario: Unknown service
- **WHEN** the user runs `hactl query light.nope`
- **THEN** it fails with `not_found` naming `light.nope`

### Requirement: Query arguments and failures
`hactl query` SHALL take the service id, target flags and `--data` as `hactl call` does, with the same checks, and fail as `call` does when HA rejects the call or does not answer. It SHALL NOT accept `--wait` or `--response`.

#### Scenario: Unknown target
- **WHEN** the user runs `hactl query calendar.get_events --entity calendar.nope`
- **THEN** it fails with `not_found` naming `calendar.nope`, and no service is called

#### Scenario: Call flag
- **WHEN** the user runs `hactl query calendar.get_events --wait 5`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: The command tells whether the instance can change
`hactl call` SHALL be the only command that can change the instance. `ctx` and `upgrade` change only the local machine. A command or flag that changes the instance SHALL NOT be added to a command that reads. The top-level help SHALL say which commands only read.

#### Scenario: Help
- **WHEN** the user runs `hactl --help`
- **THEN** it says that `get`, `logs`, `query` and `template` only read, and that `call` can change the instance

### Requirement: Query help
`hactl query --help` SHALL describe which services it accepts and how to find them with `hactl get services`, every flag, the output, that it relies on the integration's own claim that the service only returns data, and that the data can be private.

#### Scenario: Help
- **WHEN** the user runs `hactl query --help`
- **THEN** it names `hactl get services`, `"required"` and the reliance on the integration
