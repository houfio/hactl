## ADDED Requirements

### Requirement: Config entry diagnostics
`hactl get integrations <entry-id> --diagnostics` SHALL print the config entry's diagnostics download exactly as Home Assistant returns it, without SSH. An entry whose integration does not offer config entry diagnostics SHALL fail with `not_found`. A token without admin rights SHALL fail with `unauthorized`. The command SHALL NOT change the instance.

#### Scenario: Matter entry diagnostics
- **GIVEN** a `matter` config entry `e1` whose diagnostics list each node's attributes
- **WHEN** the user runs `hactl get integrations e1 --diagnostics`
- **THEN** it prints HA's download for `e1` unchanged, including each node's attributes

#### Scenario: No diagnostics support
- **GIVEN** config entry `e2` belongs to an integration without config entry diagnostics
- **WHEN** the user runs `hactl get integrations e2 --diagnostics`
- **THEN** it fails with `not_found` naming `e2`

### Requirement: Device diagnostics
`hactl get devices <id> --diagnostics` SHALL print a JSON array of `{ entry, domain, diagnostics }`, sorted by `entry`, with one item per config entry of the device whose integration offers device diagnostics, `diagnostics` being HA's download unchanged. A device without any such entry SHALL fail with `not_found`; a token without admin rights SHALL fail with `unauthorized`.

#### Scenario: Matter device
- **GIVEN** device `d1` belongs to `matter` entry `e1`, which offers device diagnostics
- **WHEN** the user runs `hactl get devices d1 --diagnostics`
- **THEN** it prints one item with `entry: "e1"`, `domain: "matter"` and HA's device download as `diagnostics`

#### Scenario: Device without diagnostics
- **GIVEN** device `d2` has no config entry offering device diagnostics
- **WHEN** the user runs `hactl get devices d2 --diagnostics`
- **THEN** it fails with `not_found` naming `d2`

### Requirement: Diagnostics flag needs an ID
`--diagnostics` on `get integrations` and `get devices` SHALL require a positional ID and SHALL NOT combine with `--limit`, `--count` or list filters; any of these SHALL fail with `usage_error` before connecting.

#### Scenario: Without an ID
- **WHEN** the user runs `hactl get integrations --diagnostics`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: With a filter
- **WHEN** the user runs `hactl get devices d1 --diagnostics --area kitchen`
- **THEN** it fails with `usage_error` and opens no connection
