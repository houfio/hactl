# Spec Delta

## ADDED Requirements

### Requirement: Integration diagnostics in the bundle
With `--diagnostics`, `hactl diagnose` SHALL add `diagnostics`: for `--integration`, each matching config entry's diagnostics; for `--device`, the device diagnostics of each of its config entries that supports them. Each item SHALL be `{ entry, domain, data }` plus `issues` when HA returns them, redacted. HA's system information, custom components, manifest and setup times SHALL be left out.

#### Scenario: Matter integration diagnostics
- **WHEN** the user runs `hactl diagnose --integration matter --diagnostics`
- **THEN** the bundle holds `diagnostics` with the Matter config entry's ID, domain and data

#### Scenario: Device diagnostics
- **WHEN** the user runs `hactl diagnose --device 8f3c --diagnostics`
- **THEN** `diagnostics` holds that device's diagnostics from each config entry that supports them

#### Scenario: Entity target
- **WHEN** the user runs `hactl diagnose sensor.kitchen_temp --diagnostics`
- **THEN** it fails with `usage_error`, opens no connection, and the hint names `--device`

### Requirement: Missing diagnostics
An integration or config entry without diagnostics support, or a diagnostics read HA refuses, SHALL be left out and `"diagnostics"` named in `unavailable` without failing the bundle. Without `--diagnostics`, the bundle SHALL NOT read diagnostics.

#### Scenario: Integration without diagnostics
- **GIVEN** an integration offers no diagnostics
- **WHEN** the user runs `hactl diagnose --integration <domain> --diagnostics`
- **THEN** the bundle succeeds without `diagnostics` and lists `"diagnostics"` in `unavailable`

#### Scenario: Non-admin token
- **GIVEN** HA refuses diagnostics to the active token
- **WHEN** the user runs `hactl diagnose --integration matter --diagnostics`
- **THEN** the bundle succeeds without `diagnostics` and lists `"diagnostics"` in `unavailable`
