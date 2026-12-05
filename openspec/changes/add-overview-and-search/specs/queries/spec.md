# Spec Delta

## MODIFIED Requirements

### Requirement: The command tells whether the instance can change
`hactl call` SHALL be the only command that can change the instance. `ctx` and `upgrade` change only the local machine. A command or flag that changes the instance SHALL NOT be added to a command that reads. The top-level help SHALL say which commands only read.

#### Scenario: Help
- **WHEN** the user runs `hactl --help`
- **THEN** it says that `get`, `logs`, `overview`, `query`, `related`, `search` and `template` only read, and that `call` can change the instance
