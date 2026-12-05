# Spec Delta

## MODIFIED Requirements

### Requirement: get without a resource shows help
`hactl get` on its own SHALL print the help for the `get` commands and change nothing.

#### Scenario: Help
- **WHEN** the user runs `hactl get`
- **THEN** it prints the help listing `automations`, `scripts` and `scenes` alongside the existing resources, and exits with code 0
