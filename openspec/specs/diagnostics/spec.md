# diagnostics Specification

## Purpose

Troubleshoot Home Assistant by checking deployed configuration, reading device and integration diagnostics, following logs and evaluating templates.

## Requirements

### Requirement: Check the configuration
Without `--workspace`, `hactl check` SHALL have the active HA check its deployed YAML as on restart and print `{ "valid": true }` with non-empty `warnings` if present. `--strict` SHALL fail with `config_invalid` on warnings. This deployed check never uses SSH. Both modes SHALL reject arguments and flags other than `--workspace`, `--references` and `--strict` offline. Neither mode changes configuration, reloads, restarts or calls a service.

#### Scenario: Valid configuration
- **GIVEN** the instance's configuration is valid and gives no warnings
- **WHEN** running `hactl check`
- **THEN** it prints `{ "valid": true }` and exits with code 0

#### Scenario: Valid with warnings
- **GIVEN** the configuration is valid and HA warns about a deprecated option
- **WHEN** running `hactl check`
- **THEN** it prints `valid` `true` and `warnings` holding HA's text about that option, and exits with code 0

#### Scenario: Unexpected argument
- **WHEN** running `hactl check automation`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: Check help names follow-on actions
- **WHEN** running `hactl check --help`
- **THEN** it names `hactl call homeassistant.reload_all`, `hactl call automation.reload` and `hactl call homeassistant.restart`

#### Scenario: Strict warning
- **WHEN** `check --strict` receives a valid result with a package warning
- **THEN** exit 1 with the warning on stderr and empty stdout, without reloading or restarting

### Requirement: Invalid configuration and check preconditions
When HA reports the configuration invalid, `hactl check` SHALL fail with `config_invalid`, carrying HA's error text, empty stdout, and a hint to fix and check again. A missing `config` integration SHALL fail with `ha_error` naming `config` without running the check; exceeding 60 seconds SHALL fail with `timeout` naming 60 seconds.

#### Scenario: Chained apply on invalid config
- **GIVEN** `configuration.yaml` sets an unknown option under `http`
- **WHEN** running `hactl check && hactl call homeassistant.reload_all`
- **THEN** `check` fails with `config_invalid` naming `http` and that option, stdout is empty, and the service is not called

#### Scenario: Missing config integration
- **GIVEN** the instance's loaded components do not include `config`
- **WHEN** running `hactl check`
- **THEN** it fails with `ha_error` naming `config`, and no check is requested

#### Scenario: Slow hardware
- **GIVEN** HA does not answer the check within 60 seconds
- **WHEN** running `hactl check`
- **THEN** it fails with `timeout` naming 60 seconds

### Requirement: Config entry diagnostics
`hactl get integration <entry-id> --diagnostics` SHALL print the config entry's diagnostics download exactly as Home Assistant returns it, without SSH. An entry whose integration does not offer config entry diagnostics SHALL fail with `not_found`. A token without admin rights SHALL fail with `unauthorized`. The command SHALL NOT change the instance.

#### Scenario: Matter entry diagnostics
- **GIVEN** a `matter` config entry `e1` whose diagnostics list each node's attributes
- **WHEN** running `hactl get integration e1 --diagnostics`
- **THEN** it prints HA's download for `e1` unchanged, including each node's attributes

#### Scenario: No diagnostics support
- **GIVEN** config entry `e2` belongs to an integration without config entry diagnostics
- **WHEN** running `hactl get integration e2 --diagnostics`
- **THEN** it fails with `not_found` naming `e2`

### Requirement: Device diagnostics
`hactl get device <id> --diagnostics` SHALL print a JSON array of `{ entry, domain, diagnostics }`, sorted by `entry`, with one item per config entry of the device whose integration offers device diagnostics, `diagnostics` being HA's download unchanged. A device without any such entry SHALL fail with `not_found`; a token without admin rights SHALL fail with `unauthorized`.

#### Scenario: Matter device
- **GIVEN** device `d1` belongs to `matter` entry `e1`, which offers device diagnostics
- **WHEN** running `hactl get device d1 --diagnostics`
- **THEN** it prints one item with `entry: "e1"`, `domain: "matter"` and HA's device download as `diagnostics`

#### Scenario: Device without diagnostics
- **GIVEN** device `d2` has no config entry offering device diagnostics
- **WHEN** running `hactl get device d2 --diagnostics`
- **THEN** it fails with `not_found` naming `d2`

### Requirement: Diagnostics flag needs an ID
`--diagnostics` on `get integration` and `get device` SHALL require a positional ID and SHALL NOT combine with `--limit`, `--count` or list filters; any of these SHALL fail with `usage_error` before connecting.

#### Scenario: Without an ID
- **WHEN** running `hactl get integration --diagnostics`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: With a filter
- **WHEN** running `hactl get device d1 --diagnostics --area kitchen`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Print logs
`hactl logs [<source>]` SHALL print the last lines of the Core log (no source), the Supervisor log (`supervisor`) or an app's log (its slug) as plain text, oldest first, without color codes, counting a record of several lines as that many lines. `--lines <n>` keeps the last `n`; by default all Core lines HA offers and 100 for other sources. Sources other than Core need Supervisor, else `ha_error`; an unknown slug fails with `not_found`.

#### Scenario: Last lines
- **WHEN** running `hactl logs --lines 5`
- **THEN** it prints at most 5 Core log lines, the newest last

#### Scenario: No Supervisor
- **WHEN** running `hactl logs supervisor` against an instance without Supervisor
- **THEN** it fails with `ha_error` saying it needs Supervisor, and standard output is empty

### Requirement: Logs of one integration
`--integration <domain>` SHALL limit the Core log to lines of that integration and the libraries it uses, including lines continuing such a record. An unknown integration SHALL fail with `not_found`, and combining it with a source SHALL fail with `usage_error` before connecting.

#### Scenario: With a source
- **WHEN** running `hactl logs supervisor --integration demo`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Follow logs
With `--follow`, `hactl logs` SHALL print the existing lines and then each new line as HA delivers it, with no deadline however quiet the log is. Ctrl+C or a closed standard output SHALL end it with code 0. Any other end of the connection, also a normal close by HA, SHALL fail with `unreachable` without reconnecting; a Core log connection that stops answering SHALL be detected within 60 seconds.

#### Scenario: New line
- **GIVEN** `hactl logs --follow` is running
- **WHEN** HA logs a warning
- **THEN** it is printed without restarting the command

#### Scenario: Restart
- **GIVEN** `hactl logs --follow` is running
- **WHEN** HA restarts and closes the connection normally
- **THEN** it fails with `unreachable`, after the lines already printed

### Requirement: Render and print a template
`hactl template <template>` SHALL render the template on the active context's HA, reading it from standard input when `<template>` is `-`. A string result SHALL print as plain text with a newline (nothing when empty) and any other result as JSON. It SHALL NOT call a service, use SSH or need an admin token. A missing template or empty standard input SHALL fail with `usage_error` before connecting. Help SHALL say `trigger`-like variables are undefined.

#### Scenario: Expression
- **GIVEN** `light.kitchen` is on
- **WHEN** running `hactl template "{{ states('light.kitchen') }}"`
- **THEN** it prints `on` and exits with code 0

#### Scenario: List
- **WHEN** the template is `{{ [1, 2] }}`
- **THEN** it prints the JSON array of `1` and `2`

### Requirement: Template warnings and errors
Each distinct warning HA reports while rendering SHALL be written once to standard error as `warning: <message>`, without changing the output or exit code. When HA cannot render the template, the command SHALL fail with `ha_error` carrying HA's message.

#### Scenario: Undefined variable
- **WHEN** running `hactl template "a{{ nope }}b"`
- **THEN** it prints `ab`, writes `warning: 'nope' is undefined` once to standard error, and exits with code 0

#### Scenario: Syntax error
- **WHEN** running `hactl template "{{ "`
- **THEN** it fails with `ha_error` containing HA's message

### Requirement: Slow templates
`hactl template` SHALL have HA stop rendering after 5 seconds, and SHALL fail with `timeout` when HA reports exceeding that limit as either a command error or a render error event. It SHALL also fail with `timeout` if the command acknowledgement does not arrive within 10 seconds of sending, or the render result does not arrive within 10 seconds of acknowledgement.

#### Scenario: Too slow
- **WHEN** HA reports that the template exceeded the maximum execution time
- **THEN** the command fails with `timeout`

### Requirement: Deployed reference validation
`check --references` SHALL run the normal YAML check first, then compare [literal references](../discovery/spec.md#requirement-literal-reference-evidence) from the shared document scan against live IDs. Add `issues` to successful JSON, one `{kind,id,path,target:{kind,id}}` per missing target. With `--strict`, any such issue fails `config_invalid` with source, path and target on stderr. Plain `check` makes no document scan.

#### Scenario: Missing versus unavailable
- **WHEN** a stored script refers to one missing and one known but unavailable entity
- **THEN** only the missing entity appears in `issues`; `valid` describes HA's YAML check

#### Scenario: Gate a reload
- **WHEN** `check --references --strict` finds a missing area in a stored automation
- **THEN** exit 1 with empty stdout and identify the automation, field and area on stderr

### Requirement: Validation boundaries
Shared apply and sync preflight SHALL require automation triggers and actions (including legacy keys), script sequences and valid execution modes. Workspace reports SHALL give safe structural reasons and locations. Check structured package consumers against intended targets; defer plausible package providers separately from confirmed misses. Do not claim that block validation proves runtime validity.

#### Scenario: Missing required block
- **WHEN** an automation has only an alias
- **THEN** reject it even though HA has no supplied blocks to validate

#### Scenario: Package dependency
- **WHEN** a package references a removed helper and a different entity declared in package YAML
- **THEN** report the removed helper and defer the pending entity rather than inventing a live provider

### Requirement: Whole workspace check
`check --workspace` SHALL inspect the full push candidate set, including unchanged files and locked removals, without writing to HA, files, guards or the lock. Apply the same input checks, native validation, ownership and conflict rules as full push, except reference checks require `--references`. Do not substitute a deployed YAML check. Help SHALL explain connection and SSH requirements, strict mode and checks that require activation.

#### Scenario: Collect independent failures
- **WHEN** two files cannot be parsed and HA rejects a third document
- **THEN** report all three failures and still check independent valid files, without printing document contents

#### Scenario: Unavailable validation
- **WHEN** a required inventory or native validator cannot be read
- **THEN** fail with the underlying diagnostic and empty stdout, not a partial successful report

### Requirement: Intended references
`check --workspace --references` SHALL check literal references in every surviving managed document against live targets adjusted by the full push's planned creates and deletes. Do not use removed documents as consumers. Distinguish unresolved providers from confirmed missing IDs. Uncertain template evidence from reverse discovery alone SHALL NOT block deployment.

#### Scenario: Unchanged consumer
- **WHEN** a locked helper file is removed but an unchanged dashboard still uses its entity
- **THEN** identify the dashboard file, card field and missing entity even though the dashboard would not appear in a push preview

#### Scenario: Pending provider
- **WHEN** a new helper supplies an entity used by an automation
- **THEN** report a [pending runtime reference](../git-sync/spec.md#requirement-push-references-to-items-it-creates-or-deletes) as deferred with `check: reference` and `reason: entity_registration`; if the helper file is invalid, report its error and defer the unresolved check as `invalid_provider`

### Requirement: Workspace validation report
Non-strict workspace checks SHALL return `{valid,checked,issues,deferred}` and exit 0 for completed reports. Count inspected candidates once. Sort findings by workspace-relative file, document path and code. Include kind, ID, file, path (`$` for the root), severity, code, message and applicable target. `valid` means no errors in requested checks. Report unperformed checks separately with their location, check and reason.

#### Scenario: Activation is not a pass
- **WHEN** package source passes preflight but HA cannot validate its loading before deployment
- **THEN** report deferred activation rather than claiming runtime success; deferral alone does not fail strict mode

#### Scenario: CI failure
- **WHEN** `--strict` finds errors or warnings
- **THEN** exit 1 with `config_invalid`, all collected issue locations and reasons on stderr and empty stdout; otherwise return the normal report
