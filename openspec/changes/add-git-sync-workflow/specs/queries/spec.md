# Spec Delta

## MODIFIED Requirements

### Requirement: The command tells whether the instance can change
`get`, `overview`, `search`, `related`, `logs`, `history`, `logbook`, `traces`, `watch`, `template`, `check`, `diagnose`, `snapshot`, `diff` and `sync enroll|adopt|plan|pull|journal` SHALL NOT change HA. `call`, `apply`, `rollback` and `sync apply` can change HA. `query` SHALL call only response-required services and does not guarantee absence of side effects. `ctx` and `upgrade` change only this machine. Root help SHALL classify all commands.

#### Scenario: Help
- **WHEN** the user runs `hactl --help`
- **THEN** it names every read-only command above, says that `snapshot --out` and `sync enroll|adopt|plan|pull` can write local files, distinguishes the local-only `sync journal`, identifies `call`, `apply`, `rollback` and `sync apply` as the commands that can change the instance, and explains the metadata-based limit on `query`
