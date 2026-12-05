# Spec Delta

## MODIFIED Requirements

### Requirement: The command tells whether the instance can change
`get`, `overview`, `search`, `related`, `logs`, `template`, `check` and `diagnose` SHALL only read HA. Use `call` for service actions; `apply` and `rollback` can also change HA. `query` SHALL invoke only services HA marks as response-required; it does not verify that a service is free of side effects. `ctx` and `upgrade` make only local changes. Root help SHALL distinguish these behaviors without dropping other commands.

#### Scenario: Help
- **WHEN** the user runs `hactl --help`
- **THEN** it preserves existing read and write entries, identifies `call`, `apply`, and `rollback` as commands that can change HA, and explains the metadata-based limit on `query`
