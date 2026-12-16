# Config-entry helper discovery

## MODIFIED Requirements

### Requirement: Helpers
`hactl get helpers` SHALL list supported helpers sorted by `id`. Storage summaries remain `{ id, entity, name, hash }`, with no `hash` for YAML-defined items. Config-entry summaries SHALL contain `{ id, name, entities }` with sorted registry IDs of owned entities, without downloading diagnostics. `get helpers <domain>.<id>` SHALL return a UI helper with `id`, `hash`, `config` and `entity` or `entities`, or `not_found` for missing or YAML-defined helpers.

#### Scenario: One helper
- **WHEN** running `hactl get helpers input_boolean.guest_mode`
- **THEN** it prints its `id`, `entity`, `hash` and `config`

#### Scenario: Multiple tariffs
- **WHEN** a UI utility meter owns several sensors and a selector
- **THEN** list one `utility_meter.<entry_id>` with all their entity IDs, even if one is disabled or renamed

## ADDED Requirements

### Requirement: Complete config-entry helper reads
For UI `utility_meter` and `derivative` entries, detail SHALL return only reproducible options as `config`, not diagnostics or entry bookkeeping. Hash that canonical file form. Match the exact domain and entry ID before accepting data. An existing entry with missing, redacted, incompatible or incomplete diagnostics SHALL fail `ha_error` rather than appear absent. Preserve authentication and transport errors.

#### Scenario: One helper detail
- **WHEN** reading a utility meter with a daily cycle and tariffs
- **THEN** include cycle and tariffs even though the options form omits them; exclude runtime sensor readings, timestamps and unrelated diagnostic data

#### Scenario: Missing read capability
- **WHEN** a known derivative entry has no usable diagnostics handler
- **THEN** return no partial configuration and identify the required read capability without suggesting creation
