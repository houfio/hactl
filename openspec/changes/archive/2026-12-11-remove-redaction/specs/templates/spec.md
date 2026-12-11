## ADDED Requirements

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

## REMOVED Requirements

### Requirement: Render a template
**Reason**: Merged into "Render and print a template".
**Migration**: None.

### Requirement: Template output
**Reason**: Merged into "Render and print a template".
**Migration**: None.

### Requirement: Template from standard input
**Reason**: Merged into "Render and print a template".
**Migration**: None.

### Requirement: Template warnings
**Reason**: Merged into "Template warnings and errors".
**Migration**: None.

### Requirement: Template errors
**Reason**: Merged into "Template warnings and errors".
**Migration**: None.
