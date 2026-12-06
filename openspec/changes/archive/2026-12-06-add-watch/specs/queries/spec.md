# Spec Delta

## ADDED Requirements

### Requirement: Watch is read-only
`hactl watch` SHALL only read from the instance and SHALL NOT change it. Root `hactl --help` SHALL list `watch` among the commands that only read.

#### Scenario: Help
- **WHEN** the user runs `hactl --help`
- **THEN** it names `watch` among the commands that only read
