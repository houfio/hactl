# Spec Delta

## ADDED Requirements

### Requirement: Sync distinguishes HA reads from writes
`hactl sync adopt`, `hactl sync plan` and `hactl sync pull` SHALL only read HA, although they can write local files. Only explicit approved `hactl sync apply` can mutate HA in this command group. Root help SHALL identify these behaviors alongside the guarded config commands.

#### Scenario: Help
- **WHEN** the user runs `hactl --help`
- **THEN** it distinguishes read-only sync commands from `sync apply`, which can change the instance
