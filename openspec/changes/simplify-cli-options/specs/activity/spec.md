# Spec Delta

## MODIFIED Requirements

### Requirement: Period history
`history <id>... --period <period>` SHALL query HA statistics for `5minute`, `hour`, `day`, `week`, `month` or `year` using the shared time window. For both samples and summaries validate IDs against Recorder metadata, not live entities. Unknown IDs fail `not_found` before fetching samples. No SSH or admin privileges are required. Without either `--period` or `--summary`, keep raw entity state history and do not request statistics.

#### Scenario: Mixed series
- **GIVEN** a retired sensor and an external meter both have Recorder metadata but neither has a current state
- **WHEN** running `hactl history sensor.retired meter:import --since 90d --period day`
- **THEN** query both statistics without requiring registered entities

#### Scenario: Unknown statistic
- **WHEN** one requested ID is a live entity without statistic metadata
- **THEN** name it in `not_found`, make no period query and print no partial result

### Requirement: Statistic metrics
For samples or summaries, repeatable `--metric` SHALL request only the selected metrics from HA, defaulting to all: `mean`, `min`, `max`, `sum`, `state`, `change` and `lastReset`. Use HA's `change`, not local subtraction. Unknown periods or metrics, `--metric` in raw mode, or `--attributes` or `--all-changes` in either statistic mode SHALL fail offline with `usage_error`.

#### Scenario: Consumption only
- **WHEN** running `hactl history meter:import --since 365d --period month --metric change`
- **THEN** request change alone and return no cumulative sum even if HA supplies one

#### Scenario: Raw flags with aggregates
- **WHEN** running `hactl history sensor.temperature --period hour --attributes`
- **THEN** reject the combination before connecting

### Requirement: Hourly statistic summaries
`history <id>... --summary` SHALL query hourly statistics and return one report per distinct ID in request order, not samples. Include ID, requested bounds, display and stored units when known, first and last recorded bucket starts in the window and latest selected non-null metrics from the last bucket only. Use UTC ISO timestamps and normal metric rules. Reject `--summary` with any `--period` or `--limit` offline with `usage_error`.

#### Scenario: Summary defaults
- **WHEN** neither bound is given
- **THEN** use the 24 completed UTC hours ending at the start of the current hour; specifying either bound restores ordinary window rules

#### Scenario: Zero is recorded
- **WHEN** the latest bucket contains `state: 0`, `sum: 0` and no change
- **THEN** retain both zeros, omit change and never borrow an older value or infer zero consumption

#### Scenario: Known but empty
- **WHEN** a known series has no recorded buckets in the window
- **THEN** omit first, last and latest and report all complete hours missing; unknown IDs and failed reads retain their normal errors

#### Scenario: Redundant hourly period
- **WHEN** running `history meter:import --period hour --summary`
- **THEN** reject before connecting and suggest using `--summary` alone
