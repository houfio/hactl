# Energy preferences

## ADDED Requirements

### Requirement: Energy singleton
Unlike a collection, `hactl get energy` SHALL return one `{ id: "preferences", hash, config }` without an ID argument, list flags or SSH. `config` SHALL contain the ordered `energy_sources`, `device_consumption`, `device_consumption_water` and `device_consumption_gas` lists, with absent lists normalized to empty. Hash only this canonical file form, excluding generated source fields when derived from power configuration.

#### Scenario: Additional preference sections
- **WHEN** HA returns extra top-level sections
- **THEN** exclude them from the managed form and report their sorted names in `unmanaged` alongside `config`, omitting `unmanaged` if empty

#### Scenario: No preferences yet
- **WHEN** HA specifically reports no preferences
- **THEN** fail `not_found` with a hint to initialize via apply, not a fabricated empty dashboard

#### Scenario: Missing capability
- **WHEN** HA does not recognize the Energy command or returns malformed managed data
- **THEN** fail `ha_error` without treating the dashboard as absent or returning a partial object
