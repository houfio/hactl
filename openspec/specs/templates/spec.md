# templates Specification

## Purpose

Lets a person or script try a Jinja template against an instance and see what it returns, without being able to change the instance.

## Requirements

### Requirement: Render a template
`hactl template <template>` SHALL render the template on the active context's HA and print the result to standard output. It SHALL NOT call a service, use SSH, need an admin token or ask for confirmation.

#### Scenario: Expression
- **GIVEN** `light.kitchen` is on
- **WHEN** the user runs `hactl template "{{ states('light.kitchen') }}"`
- **THEN** it prints `on` and exits with code 0

#### Scenario: No template
- **WHEN** the user runs `hactl template`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Template output
A string result SHALL be printed as plain text ending in a newline, and nothing when it is empty. Any other value HA returns SHALL be printed as JSON.

#### Scenario: List
- **WHEN** the template is `{{ [1, 2] }}`
- **THEN** it prints the JSON array of `1` and `2`

#### Scenario: Empty result
- **WHEN** the template renders to an empty string
- **THEN** it prints nothing and exits with code 0

### Requirement: Template warnings
Each distinct warning HA reports while rendering SHALL be written once to standard error as `warning: <message>`. Warnings SHALL NOT change the output or the exit code.

#### Scenario: Undefined variable
- **WHEN** the user runs `hactl template "a{{ nope }}b"`
- **THEN** it prints `ab`, writes `warning: 'nope' is undefined` once to standard error, and exits with code 0

### Requirement: Template from standard input
With `-` as the template, `hactl template` SHALL read it from standard input up to its end. Empty input SHALL fail with `usage_error` without opening a connection.

#### Scenario: File
- **GIVEN** `sensor.jinja` holds a template of several lines
- **WHEN** the user runs `hactl template - < sensor.jinja`
- **THEN** it prints what the whole file renders to

#### Scenario: Empty input
- **WHEN** the user runs `hactl template -` with empty standard input
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Template errors
When HA cannot render the template, the command SHALL fail with `ha_error` carrying HA's message, with standard output empty.

#### Scenario: Syntax error
- **WHEN** the user runs `hactl template "{{ "`
- **THEN** it fails with `ha_error` containing HA's message

#### Scenario: Missing variable
- **WHEN** the user runs `hactl template "{{ trigger.to_state.state }}"`
- **THEN** it fails with `ha_error` saying `trigger` is undefined

### Requirement: Slow templates
`hactl template` SHALL have HA stop rendering after 5 seconds, and SHALL fail with `timeout` when HA reports exceeding that limit as either a command error or a render error event. It SHALL also fail with `timeout` if the command acknowledgement does not arrive within 10 seconds of sending, or the render result does not arrive within 10 seconds of acknowledgement.

#### Scenario: Too slow
- **WHEN** HA reports that the template exceeded the maximum execution time
- **THEN** the command fails with `timeout`

### Requirement: Template help
`hactl template --help` SHALL describe the argument and `-`, the output, warnings, that nothing on the instance can be changed, the time limit, and what redaction cannot catch.

#### Scenario: Help
- **WHEN** the user runs `hactl template --help`
- **THEN** it names `-`, JSON output, warnings, the time limit and the redaction limit

### Requirement: Testing help
`hactl template --help` SHALL say that variables an automation or script would supply, such as `trigger`, are not defined. It SHALL give examples for an expression, a list, a template from a file and standing in for a variable with `{% set %}`.

#### Scenario: Variables
- **WHEN** the user runs `hactl template --help`
- **THEN** it names `trigger` and `{% set %}`, and shows the examples
