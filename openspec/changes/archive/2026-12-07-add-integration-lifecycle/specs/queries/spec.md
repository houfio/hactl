# Spec Delta

## MODIFIED Requirements

### Requirement: The command tells whether the instance can change
`get`, `overview`, `search`, `related`, `logs`, `history`, `logbook`, `traces`, `watch`, `template`, `check`, `diagnose`, `snapshot` and `diff` SHALL only read the instance. `call`, `apply`, `rollback` and the commands whose own capability says so can change it. `query` SHALL invoke only services HA marks as requiring a response; it does not verify that a service is free of side effects. `ctx` and `upgrade` change only this machine. Root help SHALL state which group every command belongs to.

#### Scenario: Help
- **WHEN** the user runs `hactl --help`
- **THEN** it names every read-only command, says that `snapshot --out` writes only a local file, names every command that can change the instance, and explains the metadata-based limit on `query`
