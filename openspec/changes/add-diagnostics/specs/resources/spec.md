# Spec Delta

## MODIFIED Requirements

### Requirement: get without a resource shows help
`hactl get` on its own SHALL print the help for the `get` commands and change nothing.

#### Scenario: Help
- **WHEN** the user runs `hactl get`
- **THEN** it prints the help listing `entities`, `devices`, `areas`, `floors`, `labels`, `services`, `integrations` and `repairs`, and exits with code 0
