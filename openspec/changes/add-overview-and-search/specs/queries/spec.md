# Spec Delta

## ADDED Requirements

### Requirement: Overview, search and related are read-only
`hactl overview`, `hactl search` and `hactl related` SHALL only read from the instance and SHALL NOT change it. Root `hactl --help` SHALL list `overview`, `search` and `related` among the commands that only read.

#### Scenario: Help
- **WHEN** the user runs `hactl --help`
- **THEN** it names `overview`, `search` and `related` among the commands that only read
