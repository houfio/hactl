# Spec Delta

## ADDED Requirements

### Requirement: Config resource types in get help
`hactl get --help` SHALL list `automations`, `scripts` and `scenes` alongside the other read-only resource types.

#### Scenario: Help
- **WHEN** the user runs `hactl get --help`
- **THEN** it lists `automations`, `scripts` and `scenes`
