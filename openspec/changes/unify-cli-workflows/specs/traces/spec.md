## MODIFIED Requirements

### Requirement: Run behind a context
`hactl traces --event-context <context-id>` SHALL print the automation or script run that produced that HA event context, as `hactl traces <id> <run>` would, respecting `--summary`. Combining it with `<id>` or `<run>` SHALL fail with `usage_error` before connecting, and an unknown context SHALL fail with `not_found`.

#### Scenario: Correlate from the logbook
- **GIVEN** HA maps context `01ABC` to a run of `automation.hall_light`
- **WHEN** running `hactl traces --event-context 01ABC`
- **THEN** it prints that run with its steps and `context` `01ABC`
