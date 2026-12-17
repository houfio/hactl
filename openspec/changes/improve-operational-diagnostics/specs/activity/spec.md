# Spec Delta

## MODIFIED Requirements

### Requirement: Time window
`history` and `logbook` SHALL accept `--since` and `--until` as whole durations before now (`s`, `m`, `h`, `d`), ISO dates or timestamps, or HA calendar bounds. ISO dates mean client-local midnight; offsetless timestamps use client time. Default to one hour ending now. Reject malformed bounds, future starts and non-increasing windows with `usage_error` offline, except comparisons requiring HA's timezone follow timezone resolution. The end MAY be in the future.

#### Scenario: Duration
- **WHEN** running `hactl logbook --since 2h`
- **THEN** it prints the entries of the last two hours

#### Scenario: Absolute window
- **WHEN** running `hactl logbook --since 2026-01-01T08:00 --until 2026-01-01T09:00`
- **THEN** it prints the entries between those local times

#### Scenario: Unreadable time
- **WHEN** running `hactl logbook --since someday`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: Reversed window
- **WHEN** running `hactl logbook --since 1h --until 2h`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: Past start and future end
- **GIVEN** the current time is `2026-01-01T09:00:00Z`
- **WHEN** running `hactl logbook` or `hactl history sensor.kitchen_temp` with `--since 2026-01-01T08:00:00Z --until 2026-01-01T10:00:00Z`
- **THEN** the command accepts the window and queries HA with those endpoints

#### Scenario: Reversed history window
- **WHEN** running `hactl history sensor.kitchen_temp --since 1h --until 2h`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Statistic series output
Without `--summary`, period history SHALL return one `{id,unit?,statistics}` per distinct ID in request order, using the [metadata unit](../resources/spec.md#requirement-recorder-statistic-metadata). Keep HA's `start` and `end` for each bucket and selected non-null metrics. Timestamps including `lastReset` are ISO 8601 UTC; other metrics are numbers. Preserve zero. Keep the newest `--limit` buckets per ID, oldest first. Never synthesize samples.

#### Scenario: No samples
- **WHEN** HA omits a known statistic from the sample response
- **THEN** return that series with `statistics: []` and exit successfully

#### Scenario: Multiple measurements
- **WHEN** requesting `--metric min --metric max --limit 2` for two IDs with three buckets each
- **THEN** return each series' last two buckets in chronological order, retaining `min: 0` and omitting null maxima

#### Scenario: Calendar boundaries
- **WHEN** HA returns a 23-hour day across a daylight saving transition
- **THEN** preserve the two returned instants rather than adding 24 hours or clipping to the requested window

## ADDED Requirements

### Requirement: Recorded decision summaries
Single-run `traces --summary` SHALL keep run identity, context, trigger, status and ordered `steps` with path and time. Include recorded trigger details, condition outcomes and comparisons, selected branches, action attempts, child links, final step and errors. Preserve repeats. Use only run evidence, never current configuration, current state or re-evaluation. Exclude variable dumps, arbitrary action payloads and raw templates.

#### Scenario: Selected branch
- **WHEN** a recorded numeric test fails and the next choose branch calls a service
- **THEN** include the tested entity, observed value, threshold, failed outcome, selected branch index and attempted service where recorded, not actions from unselected branches

#### Scenario: Repeated actions
- **WHEN** a script repeats the same step twice and the second execution errors
- **THEN** preserve both attempts in time order, attaching the error only to the second

#### Scenario: Same trace via context
- **WHEN** the same run is selected by event context, explicit run ID or `last`
- **THEN** report the same summary evidence and leave full detail and run lists unchanged

### Requirement: Trace evidence limits
Decision outcomes SHALL distinguish `passed`, `failed`, `skipped`, `error` and `unknown`. Require positive evidence for skipping. Do not interpret an absent step, omitted result or missing comparison as false. Include explicit summary limitations for unavailable step data or uninterpretable decisions. Help SHALL distinguish an attempted action from proof of its effect.

#### Scenario: Incomplete trace
- **WHEN** a condition has no recorded outcome, another explicitly skipped execution and a sibling is absent
- **THEN** mark the first unknown, the second skipped and invent no step for the sibling

#### Scenario: No detailed steps retained
- **WHEN** a stored run lacks step data
- **THEN** return available run fields, empty steps and a limitation rather than a fabricated explanation

### Requirement: HA calendar bounds
`today` and `yesterday` SHALL denote the start of the corresponding calendar date in HA's configured timezone, using one observation of now. Use the same bounds for raw history, statistics and logbook. Durations remain elapsed time. Missing or invalid required timezone data SHALL fail `ha_error` rather than use the client's zone. Ordinary windows need no timezone lookup.

#### Scenario: Different client date
- **WHEN** the client and HA disagree on today's date and the window is `--since yesterday --until today`
- **THEN** request the previous HA day from its start up to the next day boundary, including any offset transition

#### Scenario: Mixed bounds
- **WHEN** a resolved calendar start is later than an explicit end
- **THEN** reject before any sample or logbook request

### Requirement: Hourly statistic summaries
`history <id>... --period hour --summary` SHALL return one report per distinct ID in request order, not samples. Include ID, requested bounds, display and stored units when known, first and last recorded bucket starts in the window and latest selected non-null metrics from the last bucket only. Use UTC ISO timestamps and normal metric rules. Reject summary without hourly statistics or with `--limit` offline.

#### Scenario: Zero is recorded
- **WHEN** the latest bucket contains `state: 0`, `sum: 0` and no change
- **THEN** retain both zeros, omit change and never borrow an older value or infer zero consumption

#### Scenario: Known but empty
- **WHEN** a known series has no recorded buckets in the window
- **THEN** omit first, last and latest and report all complete hours missing; unknown IDs and failed reads retain their normal errors

### Requirement: Hourly coverage
Each summary SHALL report `expected`, `recorded`, `missing` and consecutive missing ranges `gaps` with inclusive start and exclusive end. Count only whole Recorder hours contained in the requested window and finished by now. Count each interval once regardless of metric presence. Exclude and identify partial or future intervals separately. Help SHALL distinguish time coverage, metric availability and actual consumption.

#### Scenario: Short and long days
- **WHEN** summarizing a previous HA day spanning a one-hour spring or autumn clock change
- **THEN** expect 23 or 25 hours respectively and distinguish both occurrences of a repeated hour by instant

#### Scenario: Middle gap and open hour
- **WHEN** two consecutive completed hours are absent, a third has a bucket without the selected metric and the current hour is unfinished
- **THEN** report one two-hour gap, count the third as recorded with metric unavailable and do not count the open hour as missing
