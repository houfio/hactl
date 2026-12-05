# Spec Delta

## MODIFIED Requirements

### Requirement: The command tells whether the instance can change
`get`, `logs`, `template`, `check` and `diagnose` SHALL only read the instance. `call`, `apply`, and `rollback` SHALL be the commands for actions that change the instance. `query` SHALL invoke only services that HA marks as requiring a response; it does not independently verify that an integration's service has no side effects. Local changes made by `ctx` and `upgrade` do not change the instance. The top-level help SHALL distinguish these behaviors.

#### Scenario: Help
- **WHEN** the user runs `hactl --help`
- **THEN** it identifies the read commands, `call`, `apply`, and `rollback` for actions, and the metadata-based limit on `query`
