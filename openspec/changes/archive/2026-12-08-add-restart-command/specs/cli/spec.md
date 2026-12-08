# Spec Delta

## MODIFIED Requirements

### Requirement: Commands that can change the instance
`call`, `restart`, `apply`, `rollback`, `integration` writes, `registry` writes, `components push` and `sync apply` can change HA. `query` SHALL invoke only services HA marks as requiring a response, relying on the integration's claim. Root help SHALL state this classification.

#### Scenario: Root help classifies commands
- **WHEN** the user runs `hactl --help`
- **THEN** it names every read-only command, the writers that only change this machine, every command that can change the instance, and explains the metadata-based limit on `query`
