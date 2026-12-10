## ADDED Requirements

### Requirement: Runs of an automation or script
`hactl traces <id>` SHALL print the runs HA stored for an `automation` or `script` entity ID as a JSON array, oldest first, each with `run`, `start`, `state` and the summary fields HA gives, such as `trigger` and `error`. Another ID SHALL fail with `usage_error` before connecting; an unknown entity, or an automation without an `id` (HA keeps no traces for it), SHALL fail with `not_found`. It SHALL NOT change the instance.

#### Scenario: Runs
- **GIVEN** `automation.hall_light` has run twice
- **WHEN** the user runs `hactl traces automation.hall_light`
- **THEN** it prints two runs, the older first

#### Scenario: Other domain
- **WHEN** the user runs `hactl traces light.kitchen`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: One run
`hactl traces <id> <run>` SHALL print that run (`last` meaning the newest) with its `context` and `steps` in order, each step with `path`, `time` and, as recorded, `result`, `error`, `templateErrors` and the variables changed at that step. A step that started a script SHALL have `child` with its entity `id` and `run`. `--summary` SHALL drop step variables. An unknown run SHALL fail with `not_found`.

#### Scenario: Steps
- **GIVEN** a run of `automation.hall_light` passed a condition and called `light.turn_on`
- **WHEN** the user runs `hactl traces automation.hall_light last`
- **THEN** `steps` holds the trigger, the condition and the action, in that order

#### Scenario: Called script
- **GIVEN** an action of the run started `script.notify_all`
- **WHEN** the user reads the run
- **THEN** that step has `child` with `id` `script.notify_all` and the script's `run`

### Requirement: Run behind a context
`hactl traces --context <context-id>` SHALL print the automation or script run that produced that HA event context, as `hactl traces <id> <run>` would, respecting `--summary`. Combining it with `<id>` or `<run>` SHALL fail with `usage_error` before connecting, and an unknown context SHALL fail with `not_found`.

#### Scenario: Correlate from the logbook
- **GIVEN** HA maps context `01ABC` to a run of `automation.hall_light`
- **WHEN** the user runs `hactl traces --context 01ABC`
- **THEN** it prints that run with its steps and `context` `01ABC`

## REMOVED Requirements

### Requirement: Reverse context lookup
**Reason**: Restated as "Run behind a context".
**Migration**: None.


### Requirement: List the runs
**Reason**: Merged into "Runs of an automation or script".
**Migration**: None.

### Requirement: Which automations and scripts have traces
**Reason**: Merged into "Runs of an automation or script" and "One run".
**Migration**: None.

### Requirement: Read one run
**Reason**: Merged into "One run".
**Migration**: None.

### Requirement: Steps
**Reason**: Merged into "One run".
**Migration**: None.
