## ADDED Requirements

### Requirement: Explicit statistic search
`search` SHALL include statistic metadata only when `--kind statistic` is requested. Match the same fields as [statistic collection filters](../resources/spec.md#requirement-statistic-collection-filters), using normal ranking and one shared limit across selected kinds. Never read samples. Help SHALL distinguish opt-in kinds from defaults. Statistics are not configuration documents.

#### Scenario: Recorder is optional
- **WHEN** running `hactl search solar` on an installation without Recorder
- **THEN** search the default inventories without requesting statistics

#### Scenario: Shared ID across inventories
- **GIVEN** an entity and statistic both named by ID `sensor.solar`
- **WHEN** running `hactl search sensor.solar --kind statistic --kind entity --limit 2`
- **THEN** return two exact hits, entity then statistic, each usable with `get` unchanged

#### Scenario: No configuration scan
- **WHEN** running `hactl search solar --kind statistic --config`
- **THEN** fail with `usage_error` without connecting
