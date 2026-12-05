# Spec Delta

## ADDED Requirements

### Requirement: Traces, logbook and history are redacted
Every value printed by `hactl traces`, `hactl logbook` and `hactl history` SHALL be redacted under the shared redaction rules with no way to turn redaction off: credential patterns in trace errors, template errors and logbook messages; known secret values from current states and attributes (`hideSecrets`, aborting before querying if states cannot be read); and full `redactData` with the active token.

#### Scenario: Trace variable
- **WHEN** a trace step's variables hold `api_key: "abc"`
- **THEN** `hactl traces` prints it as `api_key: "REDACTED"`

#### Scenario: Trace error
- **WHEN** a trace step's `error` says `login failed for password=hunter2`
- **THEN** it shows `password=REDACTED`

#### Scenario: Trace variable from a secret
- **GIVEN** `input_text.alarm` has `mode` `password` and state `hunter2`
- **WHEN** a trace step set a variable to `hunter2` from that helper
- **THEN** `hactl traces` prints the variable as `REDACTED`

#### Scenario: Logbook message from a secret
- **GIVEN** `input_text.alarm` has `mode` `password` and state `hunter2`
- **WHEN** a logbook message written by an automation says `alarm set to hunter2`
- **THEN** `hactl logbook` prints `alarm set to REDACTED`

#### Scenario: States cannot be read
- **WHEN** reading `get_states` fails before querying traces, logbook or history
- **THEN** the command fails and no trace, logbook or history entry is printed

### Requirement: Secret states in traces, the logbook and history
A state object in a trace, with `entity_id`, `state` and `attributes`, SHALL have its state hidden as an entity's state is. A logbook or history entry's `state` (and a logbook cause's `state`) SHALL be hidden when the entity's state would be hidden now, judged by its current attributes, also when the recorded value differs from the current one.

#### Scenario: Old password value in logbook or history
- **GIVEN** `input_text.alarm` has `mode` `password`
- **WHEN** the logbook or history holds an earlier value of `input_text.alarm`
- **THEN** `hactl logbook` and `hactl history` print that entry's `state` as `REDACTED`

#### Scenario: Named sensor
- **WHEN** the logbook or history holds a change of `sensor.guest_wifi_password`
- **THEN** its `state` is printed as `REDACTED`

### Requirement: Service-call codes in traces
In a trace, the value of a `code` key in the data of a service call that a step recorded SHALL be hidden, as such calls carry alarm and lock codes.

#### Scenario: Alarm code
- **WHEN** a run called `alarm_control_panel.alarm_disarm` with `code` `1234`
- **THEN** `hactl traces` prints that step's `code` as `REDACTED`
