# Spec Delta

## ADDED Requirements

### Requirement: Bound logbook result rows
`hactl logbook --limit <n>` SHALL accept a positive decimal integer no greater than `Number.MAX_SAFE_INTEGER`. It SHALL return at most the newest `n` matching entries in their existing oldest-first order. Invalid bounds SHALL fail with `usage_error` without a network call. Omitting the flag SHALL preserve the existing result.

#### Scenario: Keep newest results in chronological order
- **GIVEN** three matching entries ordered from oldest to newest
- **WHEN** logbook is run with `--limit 2`
- **THEN** it prints the newest two, with the older of the two first

#### Scenario: Invalid bound
- **WHEN** logbook is run with `--limit 0`
- **THEN** it fails with `usage_error` without contacting HA
