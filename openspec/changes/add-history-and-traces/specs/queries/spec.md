# Spec Delta

## ADDED Requirements

### Requirement: History, logbook and traces are read-only
`hactl history`, `hactl logbook` and `hactl traces` SHALL only read from the instance and SHALL NOT change it. Root `hactl --help` SHALL add them to the existing read-only list, preserving discovery and other entries.

#### Scenario: Help
- **WHEN** the user runs `hactl --help`
- **THEN** it names `history`, `logbook` and `traces` among the commands that only read
