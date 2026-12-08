# restart Specification

## Purpose

Lets a person or agent restart Home Assistant and learn whether it came back, without polling by hand.

## Requirements

### Requirement: Restart and wait
`hactl restart` SHALL call `homeassistant.restart`, wait for the connection to close, then reconnect until `get_config` reports `RUNNING`, and print `{ restarted: true, seconds, version }`. A `RUNNING` answer SHALL count only after the original connection has closed. It SHALL NOT use SSH or Supervisor.

#### Scenario: Successful restart
- **WHEN** the user runs `hactl restart` and HA restarts within the timeout
- **THEN** it prints `restarted: true`, the seconds until HA ran again and the running version, and exits 0

#### Scenario: Still starting
- **GIVEN** HA accepts connections again but reports `STARTING`
- **WHEN** the command polls
- **THEN** it keeps waiting until HA reports `RUNNING` or the timeout passes

### Requirement: Restart refused
When HA answers the restart call with an error before closing the connection, the command SHALL fail with `ha_error` carrying HA's message and SHALL NOT wait.

#### Scenario: Invalid configuration
- **GIVEN** the configuration fails HA's check
- **WHEN** the user runs `hactl restart`
- **THEN** it fails with `ha_error` holding HA's configuration error, and HA keeps running

### Requirement: Restart deadline
`--timeout <seconds>` (default 300, a positive number) SHALL bound the whole wait. When HA has not closed the connection or not reported `RUNNING` in time, the command SHALL fail with `timeout`, naming the last observed state and hinting at `hactl logs`. An invalid value SHALL fail with `usage_error` before connecting.

#### Scenario: HA does not come back
- **WHEN** HA stays unreachable until the timeout passes
- **THEN** it fails with `timeout` saying HA was last unreachable
