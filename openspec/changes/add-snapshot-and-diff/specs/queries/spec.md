# Spec Delta

## ADDED Requirements

### Requirement: Snapshot and diff are read-only against HA
`hactl snapshot` and `hactl diff` SHALL never change the Home Assistant instance. `hactl snapshot --out <path>` writes only a local file on this machine (like `ctx` and `upgrade` act only locally). Root `hactl --help` SHALL list `snapshot` and `diff` among the commands that only read from the instance.

#### Scenario: Help
- **WHEN** the user runs `hactl --help`
- **THEN** it names `snapshot` and `diff` among the commands that only read from the instance
