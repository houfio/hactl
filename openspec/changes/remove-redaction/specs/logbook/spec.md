## ADDED Requirements

### Requirement: Print logbook entries
`hactl logbook` SHALL print the logbook entries of the time window as a JSON array, oldest first, each with an ISO 8601 UTC `time` and the fields HA gives (`name`, `message`, `entity`, `state`, `context` and others), plus `cause` when HA names what caused it, with services as `<domain>.<service>`. `--limit <n>` SHALL keep the newest `n`. It SHALL NOT need an admin token or change the instance; help SHALL point to `hactl history` for sensors with a unit.

#### Scenario: Caused by an automation
- **GIVEN** `automation.hall_light` turned on `light.hall`
- **WHEN** the user runs `hactl logbook --entity light.hall`
- **THEN** the entry for `light.hall` has `cause` naming `automation.hall_light`

#### Scenario: Keep the newest
- **GIVEN** three matching entries
- **WHEN** the user runs `hactl logbook --limit 2`
- **THEN** it prints the newest two, the older of the two first

## REMOVED Requirements

### Requirement: Read the logbook
**Reason**: Merged into "Print logbook entries".
**Migration**: None.

### Requirement: Logbook entries
**Reason**: Merged into "Print logbook entries".
**Migration**: None.

### Requirement: Bound logbook result rows
**Reason**: Merged into "Print logbook entries".
**Migration**: None.
