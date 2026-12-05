# Spec Delta

## MODIFIED Requirements

### Requirement: Everything from the instance is redacted
Every value hactl prints that comes from the instance or its host SHALL be redacted: `get` and `call` output including names, labels, states and response data, log lines, rendered templates and their warnings, traces, logbook entries, history entries, and error messages and hints carrying their text. A hidden part is replaced by `REDACTED`. There SHALL be no way to turn this off. Entity, device, area and service ids are never redacted, except where rendered text holds a secret value within one.

#### Scenario: Error message
- **WHEN** HA rejects a call with a message containing `https://u:p@host/`
- **THEN** the `ha_error` message shows `https://REDACTED@host/`

#### Scenario: State
- **WHEN** an entity's state is a URL with `?token=abc`
- **THEN** `get entities` and `call` print it with `?token=REDACTED`

#### Scenario: Id naming a credential
- **WHEN** the user runs `hactl get entities lock.secret_door`
- **THEN** its `id` is printed unchanged

#### Scenario: Trace variable
- **WHEN** a trace step's variables hold `api_key: "abc"`
- **THEN** `hactl traces` prints it as `api_key: "REDACTED"`

### Requirement: Credentials named in text
In log lines, rendered templates, their warnings and error messages, trace errors and template errors, and logbook messages, the value following a credential name SHALL also be hidden when written as `name=value`, `name: value` or with the name and value quoted, as in JSON or a Python dictionary. A quoted or bracketed value is hidden whole; an `Authorization` value includes its scheme; otherwise it ends at whitespace, a comma, `&` or a closing bracket.

#### Scenario: Assignment
- **WHEN** a log line holds `password=hunter2, user=anna`
- **THEN** it shows `password=REDACTED, user=anna`

#### Scenario: Quoted
- **WHEN** a log line holds `{'access_token': 'two words'}`
- **THEN** it shows `{'access_token': 'REDACTED'}`

#### Scenario: Bracketed
- **WHEN** a log line holds `tokens: ['abc', 'def'] done`
- **THEN** it shows `tokens: REDACTED done`

#### Scenario: Header
- **WHEN** a log line holds `Authorization: Basic dXNlcjpwYXNz`
- **THEN** neither `Basic` nor the encoded value is shown

#### Scenario: Mention without a value
- **WHEN** a log line says `Invalid password for user anna`
- **THEN** it is printed unchanged

#### Scenario: Trace error
- **WHEN** a trace step's `error` says `login failed for password=hunter2`
- **THEN** it shows `password=REDACTED`

### Requirement: Secret values in rendered text
In a rendered template, its warnings and its error messages, and in traces, logbook entries and history entries, every value that these rules hide in the instance's current states and attributes SHALL be hidden wherever it appears. A value shorter than 4 characters SHALL be hidden only when it is a whole value of the result. When those values cannot be read, nothing SHALL be rendered and no trace, logbook or history entry SHALL be printed.

#### Scenario: Password helper
- **GIVEN** `input_text.alarm` has `mode` `password` and state `hunter2`
- **WHEN** the user runs `hactl template "code is {{ states('input_text.alarm') }}"`
- **THEN** it prints `code is REDACTED`

#### Scenario: Attribute
- **GIVEN** `camera.door` has the attribute `access_token` `abc123`
- **WHEN** the user runs `hactl template "{{ state_attr('camera.door', 'access_token') }}"`
- **THEN** it prints `REDACTED`

#### Scenario: Error message
- **GIVEN** HA's rendering error quotes a secret state
- **WHEN** the command fails
- **THEN** the message shows `REDACTED` in its place

#### Scenario: Values cannot be read
- **WHEN** reading the states fails
- **THEN** the command fails and HA is not asked to render

#### Scenario: Trace variable from a secret
- **GIVEN** `input_text.alarm` has `mode` `password` and state `hunter2`
- **WHEN** a trace step set a variable to `hunter2` from that helper
- **THEN** `hactl traces` prints the variable as `REDACTED`

#### Scenario: Secret in a trigger
- **GIVEN** `input_text.alarm` has `mode` `password`
- **WHEN** a run was triggered by a change of `input_text.alarm`
- **THEN** neither its old nor its new state appears in the trace, as they are state objects of that entity

#### Scenario: Logbook message
- **GIVEN** `input_text.alarm` has `mode` `password` and state `hunter2`
- **WHEN** a logbook message written by an automation says `alarm set to hunter2`
- **THEN** `hactl logbook` prints `alarm set to REDACTED`

## ADDED Requirements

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
