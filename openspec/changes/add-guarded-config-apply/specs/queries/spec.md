# Spec Delta

## MODIFIED Requirements

### Requirement: The command tells whether the instance can change
`hactl call`, `hactl apply` and `hactl rollback` SHALL be the only commands that can change the instance. `ctx` and `upgrade` change only the local machine. A command or flag that changes the instance SHALL NOT be added to a command that reads. The top-level help SHALL say which commands only read and which can change the instance.

#### Scenario: Help
- **WHEN** the user runs `hactl --help`
- **THEN** it says which commands only read, and names `call`, `apply` and `rollback` as the commands that can change the instance
