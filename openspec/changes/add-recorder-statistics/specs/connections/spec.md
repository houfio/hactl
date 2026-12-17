## ADDED Requirements

### Requirement: Recorder statistics failures
Statistic metadata and bucket reads SHALL follow [unanswered request deadlines](#requirement-unanswered-requests). An unsupported statistics command SHALL fail with `ha_error` and a hint to check Recorder availability. Preserve authentication, permission and transport errors. Never present failed reads as empty or partial results.

#### Scenario: Missing Recorder
- **WHEN** HA returns `unknown_command` for metadata during `get statistic`
- **THEN** fail with `ha_error`, mention Recorder on stderr and leave stdout empty

#### Scenario: Slow period query
- **WHEN** HA accepts a statistics history request but does not answer within ten seconds
- **THEN** fail with `timeout` and suggest fewer IDs or a narrower window

#### Scenario: Refused mixed search
- **WHEN** HA refuses statistic metadata after entity matches were found for an explicit mixed search
- **THEN** report the refusal without printing the entity hits
