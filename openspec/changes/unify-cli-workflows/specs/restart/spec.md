## MODIFIED Requirements

### Requirement: Restart deadline
[CLI timeout](../cli/spec.md#requirement-timeout-durations) `--timeout <duration>` (default `5m`) SHALL bound the whole wait. When HA has not closed the connection or not reported `RUNNING` in time, the command SHALL fail with `timeout`, naming the last observed state and hinting at `hactl logs`. An invalid value SHALL fail with `usage_error` before connecting.

#### Scenario: HA does not come back
- **WHEN** HA stays unreachable until the timeout passes
- **THEN** it fails with `timeout` saying HA was last unreachable
