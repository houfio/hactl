# Spec Delta

## ADDED Requirements

### Requirement: Discovery outputs are redacted
`hactl overview`, `hactl search` and `hactl related` SHALL redact all instance-derived values (names, states, integration error reasons, repair placeholders and hints) under the shared redaction rules, with no way to turn redaction off.

#### Scenario: Redacted state in search
- **GIVEN** an entity's state is `https://u:p@host/feed`
- **WHEN** the user runs `hactl search feed`
- **THEN** the matching result shows `https://REDACTED@host/feed`
