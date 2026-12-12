# templates Specification

## Purpose

Lets a person or script try a Jinja template against an instance and see what it returns, without being able to change the instance.

## Requirements

### Requirement: Render and print a template
`hactl template <template>` SHALL render the template on the active context's HA, reading it from standard input when `<template>` is `-`. A string result SHALL print as plain text with a newline (nothing when empty) and any other result as JSON. It SHALL NOT call a service, use SSH or need an admin token. A missing template or empty standard input SHALL fail with `usage_error` before connecting. Help SHALL say `trigger`-like variables are undefined.

#### Scenario: Expression
- **GIVEN** `light.kitchen` is on
- **WHEN** the user runs `hactl template "{{ states('light.kitchen') }}"`
- **THEN** it prints `on` and exits with code 0

#### Scenario: List
- **WHEN** the template is `{{ [1, 2] }}`
- **THEN** it prints the JSON array of `1` and `2`

### Requirement: Template warnings and errors
Each distinct warning HA reports while rendering SHALL be written once to standard error as `warning: <message>`, without changing the output or exit code. When HA cannot render the template, the command SHALL fail with `ha_error` carrying HA's message.

#### Scenario: Undefined variable
- **WHEN** the user runs `hactl template "a{{ nope }}b"`
- **THEN** it prints `ab`, writes `warning: 'nope' is undefined` once to standard error, and exits with code 0

#### Scenario: Syntax error
- **WHEN** the user runs `hactl template "{{ "`
- **THEN** it fails with `ha_error` containing HA's message

### Requirement: Slow templates
`hactl template` SHALL have HA stop rendering after 5 seconds, and SHALL fail with `timeout` when HA reports exceeding that limit as either a command error or a render error event. It SHALL also fail with `timeout` if the command acknowledgement does not arrive within 10 seconds of sending, or the render result does not arrive within 10 seconds of acknowledgement.

#### Scenario: Too slow
- **WHEN** HA reports that the template exceeded the maximum execution time
- **THEN** the command fails with `timeout`
