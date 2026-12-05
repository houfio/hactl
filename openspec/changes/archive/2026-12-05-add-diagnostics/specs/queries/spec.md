# Spec Delta

## ADDED Requirements

### Requirement: Diagnostics commands are read-only
`hactl get integrations`, `hactl get repairs`, `hactl check` and `hactl diagnose` SHALL only read from the instance and SHALL NOT change it. Root `hactl --help` SHALL list `check` and `diagnose` among the commands that only read.

#### Scenario: Help
- **WHEN** the user runs `hactl --help`
- **THEN** it names `check` and `diagnose` among the commands that only read
