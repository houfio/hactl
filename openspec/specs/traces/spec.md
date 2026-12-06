# traces Specification

## Purpose

Lets a person or AI agent see the recent runs of an automation or script, step through what each run did and why, and correlate a context id back to the run that caused it, without being able to change the instance.

## Requirements

### Requirement: List the runs
`hactl traces <id>`, with `<id>` an `automation` or `script` entity id, SHALL print the runs Home Assistant has stored for it as a JSON array, oldest first. Each run SHALL have `run`, `start`, `state` and, when HA gives them, `finish`, `execution`, `trigger`, `lastStep`, `error` and `notTriggered`. It SHALL NOT use SSH, call a service or change the instance.

#### Scenario: Runs
- **GIVEN** `automation.hall_light` has run twice
- **WHEN** the user runs `hactl traces automation.hall_light`
- **THEN** it prints two runs, the older first, each with its `run` id, `start` and `trigger`

#### Scenario: No runs
- **GIVEN** `script.example` has never run
- **WHEN** the user runs `hactl traces script.example`
- **THEN** it prints `[]` and exits with code 0

#### Scenario: Run that did not trigger
- **WHEN** HA stored a trace of a trigger that evaluated a change but did not fire
- **THEN** that run has `notTriggered` `true`

### Requirement: Read one run
`hactl traces <id> <run>` SHALL print that run as a JSON object with the fields of a listed run, its `context` id, and `steps`: every step HA recorded, in the order they happened. `<run>` `last` SHALL mean the newest stored run. `--summary` SHALL omit step variables and keep run metadata, `context`, `trigger`, `error`, and final/errored steps; without `<run>` or `--context` it fails with `usage_error`. The run's configuration and blueprint inputs SHALL be left out.

#### Scenario: Steps
- **GIVEN** a run of `automation.hall_light` passed a condition and called `light.turn_on`
- **WHEN** the user runs `hactl traces automation.hall_light <run>`
- **THEN** `steps` holds the trigger, the condition and the action, in that order

#### Scenario: Newest run
- **WHEN** the user runs `hactl traces automation.hall_light last`
- **THEN** it prints the run that started most recently

#### Scenario: Summary mode
- **WHEN** the user runs `hactl traces automation.hall_light last --summary`
- **THEN** it prints the run's outcome, `context`, `trigger`, `error`, and compact step summary without full variable dumps

#### Scenario: No run to show
- **GIVEN** `script.example` has no stored runs
- **WHEN** the user runs `hactl traces script.example last`
- **THEN** it fails with `not_found`, and standard output is empty

### Requirement: Steps
Each step SHALL have `path` and `time`, and when HA recorded them `result`, `error`, `templateErrors` and `variables`: the variables that changed at that step, without `this`. A step that started a script run SHALL have `child` with that script's entity id as `id` and its `run`, so `hactl traces <id> <run>` can read it.

#### Scenario: Trigger variables
- **WHEN** a run was triggered by a state change
- **THEN** its first step's `variables` holds `trigger` and not `this`

#### Scenario: Called script
- **GIVEN** an action of the run started `script.notify_all`
- **WHEN** the user reads the run
- **THEN** that step has `child` with `id` `script.notify_all` and the script's `run`

#### Scenario: Failed step
- **WHEN** an action of the run raised an error
- **THEN** that step has `error` with HA's message, and the run has `error`

### Requirement: Reverse context lookup
`hactl traces --context <context-id>` SHALL call `trace/contexts` to find the automation or script run that produced `<context-id>` and print that run (respecting `--summary`). Combining `--context` with positional `<id>` or `<run>` SHALL fail with `usage_error` without connecting; an unknown context SHALL fail with `not_found`.

#### Scenario: Correlate from logbook or watch
- **GIVEN** `trace/contexts` maps `01ABC` to a run of `automation.hall_light`
- **WHEN** the user runs `hactl traces --context 01ABC`
- **THEN** it prints that run of `automation.hall_light` with its steps and `context` `01ABC`

#### Scenario: Unknown context
- **WHEN** the user runs `hactl traces --context 01NOPE`
- **THEN** it fails with `not_found` naming `01NOPE`

### Requirement: Which automations and scripts have traces
An id outside the `automation` and `script` domains, or not shaped like an entity id, SHALL fail with `usage_error` without opening a connection. An entity that does not exist SHALL fail with `not_found`. An automation without an `id` in its configuration SHALL fail with `not_found`, saying HA keeps no traces for it. A `<run>` HA does not have SHALL fail with `not_found` naming it.

#### Scenario: Other domain
- **WHEN** the user runs `hactl traces light.kitchen`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: Unknown automation
- **WHEN** the user runs `hactl traces automation.nope`
- **THEN** it fails with `not_found` naming `automation.nope`

#### Scenario: Automation without id
- **GIVEN** `automation.legacy` is defined without an `id`
- **WHEN** the user runs `hactl traces automation.legacy`
- **THEN** it fails with `not_found` saying HA keeps no traces for it, with a hint to give it an `id`

#### Scenario: Unknown run
- **WHEN** the user runs `hactl traces automation.hall_light 0123abcd`
- **THEN** it fails with `not_found` naming `0123abcd`

### Requirement: Traces need an admin token
When HA refuses traces to a token it otherwise accepts, the command SHALL fail with `ha_error`, saying traces need an admin user's token.

#### Scenario: Not an admin
- **GIVEN** the context's token belongs to a user who is not an admin
- **WHEN** the user runs `hactl traces automation.hall_light`
- **THEN** it fails with `ha_error` saying an admin token is needed, and standard output is empty

### Requirement: Traces help
`hactl traces --help` SHALL describe listing, single-run reading, `last`, `--summary`, run retention, missing automation `id`, the admin token requirement, how to follow `child` and `hactl logbook --context`, and redaction limits. It SHALL explain that `--context` selects an HA event context, not a hactl connection profile.

#### Scenario: Help
- **WHEN** the user runs `hactl traces --help`
- **THEN** it names `last`, `--summary`, `--context`, `child`, `hactl logbook --context`, the admin token, the missing `id` case and the redaction limit
