# Spec Delta

## ADDED Requirements

### Requirement: State folder
The hactl state folder SHALL be `$XDG_STATE_HOME/hactl`, or `~/.local/state/hactl` when `XDG_STATE_HOME` is unset or empty. It holds `backups/` for `hactl apply` / `hactl rollback`, created atomically with folder mode `0700` and backup file mode `0600`.

#### Scenario: XDG state set
- **GIVEN** `XDG_STATE_HOME=/tmp/s`
- **THEN** the state folder is `/tmp/s/hactl`

#### Scenario: Empty XDG state treated as unset
- **GIVEN** `XDG_STATE_HOME=""`
- **THEN** the state folder is `~/.local/state/hactl`
