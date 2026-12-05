# Spec Delta

## ADDED Requirements

### Requirement: Diagnostic resource types in get help
`hactl get --help` SHALL list `integrations` and `repairs` alongside the other read-only resource types.

#### Scenario: Help
- **WHEN** the user runs `hactl get --help`
- **THEN** it lists `integrations` and `repairs`
