# Spec Delta

## Purpose

Lets a person or script ask an instance anything its templates can read, without being able to change it.

## ADDED Requirements

### Requirement: Render a template
`hactl template <template>` SHALL render the template on the active context's HA and print the result to standard output as plain text, ending in a newline. An empty result SHALL print nothing. It SHALL NOT call a service, use SSH or ask for confirmation.

#### Scenario: Expression
- **GIVEN** `light.kitchen` is on
- **WHEN** the user runs `hactl template "{{ states('light.kitchen') }}"`
- **THEN** it prints `on` and exits with code 0

#### Scenario: Empty result
- **WHEN** the template renders to nothing
- **THEN** it prints nothing and exits with code 0

#### Scenario: No template
- **WHEN** the user runs `hactl template`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Template errors
When HA cannot render the template, the command SHALL fail with `ha_error` carrying HA's message, with standard output empty.

#### Scenario: Syntax error
- **WHEN** the user runs `hactl template "{{ "`
- **THEN** it fails with `ha_error` containing HA's message

### Requirement: Template admin token
Rendering needs the token of an admin user. When HA refuses to render for a token it otherwise accepts, the command SHALL fail with `ha_error`, saying templates need an admin user's token.

#### Scenario: Not an admin
- **GIVEN** the context's token belongs to a user who is not an admin
- **WHEN** the user runs `hactl template "{{ 1 }}"`
- **THEN** it fails with `ha_error` saying an admin token is needed

### Requirement: Template help
`hactl template --help` SHALL describe the argument, the plain text output and how to get JSON with `to_json`, that nothing on the instance can be changed, the need for an admin token, the 10-second limit, and what redaction cannot catch. It SHALL give examples for floors, labels, filtering by state and searching by name.

#### Scenario: Help
- **WHEN** the user runs `hactl template --help`
- **THEN** it names `to_json`, the admin token and the redaction limit, and shows the examples
