# Spec Delta

## MODIFIED Requirements

### Requirement: Helpers
For `helper`, `<id>` SHALL be `<domain>.<id>` for a storage helper of `input_boolean`, `input_button`, `input_datetime`, `input_number`, `input_select`, `input_text`, `counter`, `timer` or `schedule`, and the file its stored settings without `id`. A YAML-defined helper SHALL fail with `conflict`. When a create yields another ID than requested, apply SHALL fail with `ha_error` naming the created ID.

#### Scenario: Create a helper
- **WHEN** running `hactl apply helper input_boolean.guest_mode --file guest.yaml` and no such helper exists
- **THEN** it creates `input_boolean.guest_mode` and verifies it

#### Scenario: Unsupported domain
- **WHEN** running `hactl apply helper sensor.x --file x.yaml`
- **THEN** it fails with `usage_error` and opens no connection

## ADDED Requirements

### Requirement: Discovery does not grant ownership
For a known read-only helper, `get --config`, `apply helper`, `delete helper` and `sync pull helper` SHALL fail with `conflict` and point to its actual management route when known. Only storage helper IDs qualify for workspace files and predicted entity references. Invalid workspace IDs SHALL fail `config_error` before writes. The capability table SHALL qualify helper writes as storage only.

#### Scenario: No partial export
- **WHEN** requesting `get helpers <id> --config` for an options-backed helper
- **THEN** fail with empty stdout without opening an options flow or acquiring a lock

#### Scenario: No indirect creation
- **WHEN** a workspace includes a config-entry helper file alongside a valid edit
- **THEN** reject the batch without writing either item
