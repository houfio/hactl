## MODIFIED Requirements

### Requirement: Check the configuration
`hactl check` SHALL have the active context's HA check its YAML configuration as it would load it on restart and print `{ "valid": true }` (adding `warnings` holding HA's warning text when non-empty; with `--strict` non-empty warnings SHALL instead fail `config_invalid`). It SHALL NOT change configuration, reload, restart, call a service, use SSH or accept arguments/flags other than `--strict` and the optional reference check (extra args fail with `usage_error` without connecting).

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

## ADDED Requirements

### Requirement: Deployed reference validation
`check --references` SHALL run the normal YAML check first, then compare [literal references](../discovery/spec.md#requirement-literal-reference-evidence) from the shared document scan against live IDs. Add `issues` to successful JSON, one `{kind,id,path,target:{kind,id}}` per missing target. With `--strict`, any such issue fails `config_invalid` with source, path and target on stderr. Plain `check` makes no document scan.

#### Scenario: Missing versus unavailable
- **WHEN** a stored script refers to one missing and one known but unavailable entity
- **THEN** only the missing entity appears in `issues`; `valid` describes HA's YAML check

#### Scenario: Gate a reload
- **WHEN** `check --references --strict` finds a missing area in a stored automation
- **THEN** exit 1 with empty stdout and identify the automation, field and area on stderr
