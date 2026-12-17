## ADDED Requirements

### Requirement: Recorder statistic metadata
`get statistic [id]` SHALL expose read-only Recorder metadata, including external and historical IDs without live entities. Return `id`, `source`, optional `name`, optional `unit` (HA display unit, otherwise stored unit), `mean` (`none`, `arithmetic` or `circular`) and boolean `sum`. Detail adds `storedUnit` and `unitClass` when known. Help for Energy and statistics SHALL show how to discover IDs and use them with `history --period`.

#### Scenario: External accumulation
- **GIVEN** a statistic `meter:import` with no entity, name or mean, supporting sums in kWh
- **WHEN** running `hactl get statistic meter:import`
- **THEN** return its exact ID, source, `unit: "kWh"`, `mean: "none"` and `sum: true`, omitting `name`

#### Scenario: Circular measurement
- **WHEN** inspecting a wind direction statistic with a circular mean and no sums
- **THEN** return `mean: "circular"` and `sum: false`

### Requirement: Statistic collection filters
`get statistic` SHALL combine exact `--source` and `--unit` filters with the shared `--search` word matching across ID, name, source and output unit before counting or limiting. Reject these filters with an individual ID offline with `usage_error`.

#### Scenario: Display units determine matches
- **GIVEN** one matching statistic stored in Wh but displayed in kWh
- **WHEN** running `hactl get statistic --source recorder --unit kWh --search solar --count`
- **THEN** print `{"count":1}` without querying samples

#### Scenario: Filters on detail
- **WHEN** running `hactl get statistic meter:import --unit kWh`
- **THEN** fail before connecting with `usage_error`
