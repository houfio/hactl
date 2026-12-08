# Spec Delta

## MODIFIED Requirements

### Requirement: Calls without an answer
When HA does not answer a sent call, the command SHALL fail with `timeout`, saying the call was sent, with a hint that it may still be running or have succeeded. For `homeassistant.restart`, the hint SHALL name `hactl restart`.

#### Scenario: Restart
- **GIVEN** HA does not answer `homeassistant.restart` within 10 seconds
- **WHEN** the user runs `hactl call homeassistant.restart`
- **THEN** it fails with `timeout` and the hint names `hactl restart`
