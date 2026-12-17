## ADDED Requirements

### Requirement: Period history
`history <id>... --period <period>` SHALL query HA statistics for `5minute`, `hour`, `day`, `week`, `month` or `year` using the shared time window. Validate all IDs against Recorder metadata, not live entities. Unknown IDs fail `not_found` before fetching samples. No SSH or admin privileges are required. Without `--period`, keep raw entity state history and do not request statistics.

#### Scenario: Mixed series
- **GIVEN** a retired sensor and an external meter both have Recorder metadata but neither has a current state
- **WHEN** running `hactl history sensor.retired meter:import --since 90d --period day`
- **THEN** query both statistics without requiring registered entities

#### Scenario: Unknown statistic
- **WHEN** one requested ID is a live entity without statistic metadata
- **THEN** name it in `not_found`, make no period query and print no partial result

### Requirement: Statistic metrics
With `--period`, repeatable `--metric` SHALL request only the selected metrics from HA, defaulting to all: `mean`, `min`, `max`, `sum`, `state`, `change` and `lastReset`. Use HA's `change`, not local subtraction. Unknown periods or metrics, `--metric` without `--period`, or `--attributes` or `--all-changes` with `--period` SHALL fail offline with `usage_error`.

#### Scenario: Consumption only
- **WHEN** running `hactl history meter:import --since 365d --period month --metric change`
- **THEN** request change alone and return no cumulative sum even if HA supplies one

#### Scenario: Raw flags with aggregates
- **WHEN** running `hactl history sensor.temperature --period hour --attributes`
- **THEN** reject the combination before connecting

### Requirement: Statistic series output
Period history SHALL return one `{id,unit?,statistics}` per distinct ID in request order, using the [metadata unit](../resources/spec.md#requirement-recorder-statistic-metadata). Keep HA's `start` and `end` for each bucket and any selected, non-null metrics. Timestamps including `lastReset` are ISO 8601 UTC; other metrics are numbers. Preserve zero. Keep the newest `--limit` buckets per ID, oldest first. Never synthesize samples.

#### Scenario: No samples
- **WHEN** HA omits a known statistic from the sample response
- **THEN** return that series with `statistics: []` and exit successfully

#### Scenario: Multiple measurements
- **WHEN** requesting `--metric min --metric max --limit 2` for two IDs with three buckets each
- **THEN** return each series' last two buckets in chronological order, retaining `min: 0` and omitting null maxima

#### Scenario: Calendar boundaries
- **WHEN** HA returns a 23-hour day across a daylight saving transition
- **THEN** preserve the two returned instants rather than adding 24 hours or clipping to the requested window

### Requirement: History mode guidance
History help SHALL distinguish raw changes, short-term five-minute statistics and hourly or coarser long-term statistics. Explain retention, the default one-hour window, HA-local calendar alignment, possible partial current periods, metric meanings and ID discovery.

#### Scenario: Interpret totals
- **WHEN** reading `hactl history --help` offline
- **THEN** show how to discover IDs with `get statistic` and query consumption with `--metric change` rather than cumulative `sum`
