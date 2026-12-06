# Spec Delta

## MODIFIED Requirements

### Requirement: The command tells whether the instance can change
`get`, `overview`, `search`, `related`, `logs`, `history`, `logbook`, `traces`, `watch`, `template`, `check`, `diagnose`, `snapshot`, `diff` and `sync adopt|plan|pull` SHALL only read the instance. `call`, `apply`, `rollback` and `sync apply` can change it. `query` SHALL invoke only services HA marks as requiring a response; it does not verify that a service is free of side effects. `ctx` and `upgrade` change only this machine. Root help SHALL say which group each command is in.

#### Scenario: Help
- **WHEN** the user runs `hactl --help`
- **THEN** it names every read-only command above, says that `snapshot --out` and the read-only sync commands write only local files, identifies `call`, `apply`, `rollback` and `sync apply` as the commands that can change the instance, and explains the metadata-based limit on `query`
