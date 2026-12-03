# Spec Delta

## ADDED Requirements

### Requirement: Secret values in rendered text
In a rendered template, its warnings and its error messages, every value that these rules hide in the instance's states and attributes SHALL be hidden wherever it appears. A value shorter than 4 characters SHALL be hidden only when it is a whole value of the result. When those values cannot be read, nothing SHALL be rendered.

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

### Requirement: Rendered structures
When a rendered template is a list or object, it SHALL also be redacted as structured data.

#### Scenario: Credential key
- **WHEN** the template is `{{ {"password": "x1"} }}`
- **THEN** the printed `password` is `REDACTED`

## MODIFIED Requirements

### Requirement: Everything from the instance is redacted
Every value hactl prints that comes from the instance or its host SHALL be redacted: `get` and `call` output including names, labels, states and response data, log lines, rendered templates and their warnings, and error messages and hints carrying their text. A hidden part is replaced by `REDACTED`. There SHALL be no way to turn this off. Entity, device, area and service ids are never redacted, except where rendered text holds a secret value within one.

#### Scenario: Error message
- **WHEN** HA rejects a call with a message containing `https://u:p@host/`
- **THEN** the `ha_error` message shows `https://REDACTED@host/`

#### Scenario: State
- **WHEN** an entity's state is a URL with `?token=abc`
- **THEN** `get entities` and `call` print it with `?token=REDACTED`

#### Scenario: Id naming a credential
- **WHEN** the user runs `hactl get entities lock.secret_door`
- **THEN** its `id` is printed unchanged

### Requirement: Credentials named in text
In log lines, rendered templates, their warnings and error messages, the value following a credential name SHALL also be hidden when written as `name=value`, `name: value` or with the name and value quoted, as in JSON or a Python dictionary. A quoted or bracketed value is hidden whole; an `Authorization` value includes its scheme; otherwise it ends at whitespace, a comma, `&` or a closing bracket.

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
