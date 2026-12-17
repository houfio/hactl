# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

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
- **THEN** accept the planned target; if the helper file is invalid, report its error and mark the dependent check unresolved, not passed

### Requirement: Workspace validation report
Non-strict workspace checks SHALL return `{valid,checked,issues,deferred}` and exit 0 for completed reports. Count inspected candidates once. Sort findings by workspace-relative file, document path and code. Include kind, ID, file, path (`$` for the root), severity, code, message and applicable target. `valid` means no errors in requested checks. Report unperformed checks separately with their location, check and reason.

#### Scenario: Activation is not a pass
- **WHEN** package source passes preflight but HA cannot validate its loading before deployment
- **THEN** report deferred activation rather than claiming runtime success; deferral alone does not fail strict mode

#### Scenario: CI failure
- **WHEN** `--strict` finds errors or warnings
- **THEN** exit 1 with `config_invalid`, all collected issue locations and reasons on stderr and empty stdout; otherwise return the normal report
