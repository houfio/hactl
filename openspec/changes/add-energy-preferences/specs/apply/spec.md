# Energy writes

## MODIFIED Requirements

### Requirement: One write command
`hactl apply <kind> <id>` SHALL write `automation`, `script`, `scene`, `helper`, `dashboard`, `area`, `floor`, `label`, `entity`, `device`, `integration` and `component`. `apply energy` SHALL take no ID. Take exactly one of `--file <path|->` (`--dir <path>` for `component`) or `--delete`, as the kind allows. Unknown kinds, wrong argument counts or disallowed input combinations SHALL fail `usage_error` before connecting.

#### Scenario: Both input and delete
- **WHEN** running `hactl apply automation evening_lights --file auto.yaml --delete`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: Delete a device
- **WHEN** running `hactl apply device 8f3c --delete`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: No reset command
- **WHEN** running `apply energy --delete` or supplying an ID to `apply energy`
- **THEN** reject before connecting

## ADDED Requirements

### Requirement: Energy document replacement
`apply energy --file <path|->` SHALL replace all four managed lists in document order, treating each omitted list as `[]`. Reject unknown input sections and malformed documents. Never submit unmanaged sections. Initialize absent preferences on first write. Use `preferences` in results, honor `--if-hash`, preview removals and verify the canonical managed result by fresh read.

#### Scenario: Replace a device list
- **GIVEN** two electricity consumers and a grid source
- **WHEN** previewing a file listing only the second consumer
- **THEN** show the removed consumer and the omitted grid source without writing; execution leaves only the second consumer

#### Scenario: Explicit clear
- **WHEN** applying `{}` to existing preferences
- **THEN** clear every managed list while preserving unmanaged sections; reject an empty or whitespace-only file before connecting

#### Scenario: Statistics are not entity IDs
- **WHEN** an accepted statistic has no matching entity in the state registry
- **THEN** do not reject it solely for that reason; report HA validation failures without silently dropping entries

#### Scenario: HA normalization
- **WHEN** HA derives `stat_rate` from `power_config` after a write
- **THEN** verification tolerates the derived value, not a changed source, lost device or reordered list
