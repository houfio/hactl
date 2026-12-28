# activity Specification

## Purpose

Inspect recorded state changes, logbook events and execution traces, correlate activity by event context and watch live events without changing the instance.

## Requirements

### Requirement: Time window
`history` and `logbook` SHALL accept `--since` and `--until` as whole durations ago (`s`, `m`, `h`, `d`), ISO dates (client midnight), timestamps (client time unless offset) or HA calendar bounds. Default to one hour ending now except for [hourly summaries](#requirement-hourly-statistic-summaries). Reject malformed bounds, future starts and non-increasing windows with `usage_error` offline unless comparison needs HA's zone. Ends may be future.

#### Scenario: Fractional bounds
- **WHEN** a bound includes sub-millisecond precision
- **THEN** round down to milliseconds before validation and use those same instants for queries and reports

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

### Requirement: Read entity state history
`hactl history <entity-id>...` SHALL read HA's recorded history without SSH or an admin token, rejecting unknown ids with `not_found` before querying it. It SHALL print a JSON array of `{ id, changes: [{ time, state, attributes? }] }` (ISO 8601 UTC `time`, oldest first), with only significant changes and no attributes by default. `--all-changes` adds attribute-only changes, `--attributes` adds each change's attributes, and `--limit <n>` keeps the newest `n` per entity.

#### Scenario: Compact default history
- **GIVEN** `sensor.kitchen_temp` has 20 recorded changes in the last hour
- **WHEN** running `hactl history sensor.kitchen_temp`
- **THEN** it prints significant state changes oldest first without attributes and exits with code 0

#### Scenario: Unknown entity
- **WHEN** running `hactl history sensor.nope`
- **THEN** it fails with `not_found` naming `sensor.nope` without querying the history

#### Scenario: Include attributes
- **WHEN** running `hactl history sensor.kitchen_temp --attributes --limit 5`
- **THEN** it prints at most 5 state entries including attributes

### Requirement: Changes without a state
`hactl history` SHALL print a change that HA recorded without a state with `state: null`.

#### Scenario: Change without a state
- **GIVEN** one of an entity's recorded changes has no state
- **WHEN** running `hactl history` for that entity
- **THEN** it prints that change with `state: null` between the others and exits with code 0

### Requirement: Print logbook entries
`hactl logbook` SHALL print the logbook entries of the time window as a JSON array, oldest first, each with an ISO 8601 UTC `time` and the fields HA gives (`name`, `message`, `entity`, `state`, `context` and others), plus `cause` when HA names what caused it, with services as `<domain>.<service>`. `--limit <n>` SHALL keep the newest `n`. It SHALL NOT need an admin token or change the instance; help SHALL point to `hactl history` for sensors with a unit.

#### Scenario: Caused by an automation
- **GIVEN** `automation.hall_light` turned on `light.hall`
- **WHEN** running `hactl logbook --entity light.hall`
- **THEN** the entry for `light.hall` has `cause` naming `automation.hall_light`

#### Scenario: Keep the newest
- **GIVEN** three matching entries
- **WHEN** running `hactl logbook --limit 2`
- **THEN** it prints the newest two, the older of the two first

### Requirement: Logbook filters
`--entity` and `--device` SHALL each be repeatable and limit the entries to those ids. HA matches `--device` only against entries it records with that device, such as device events, not against state changes of the device's entities. `--event-context <id>` SHALL limit them to entries of that HA event context, such as what one automation run caused; it is not a hactl profile. An `--entity` or `--device` that does not exist SHALL fail with `not_found` before the logbook is read.

#### Scenario: Several entities
- **WHEN** running `hactl logbook --entity light.hall --entity light.kitchen`
- **THEN** it prints only entries of those two entities

#### Scenario: One run
- **GIVEN** `hactl traces automation.hall_light last` printed `context` `01ABC`
- **WHEN** running `hactl logbook --event-context 01ABC`
- **THEN** it prints the entries of that run, such as the automation triggering and the light turning on

#### Scenario: Unknown entity
- **WHEN** running `hactl logbook --entity light.nope`
- **THEN** it fails with `not_found` naming `light.nope`, and the logbook is not read

#### Scenario: Entity without logbook entries
- **GIVEN** `sensor.outside_temperature` has a unit of measurement
- **WHEN** running `hactl logbook --entity sensor.outside_temperature`
- **THEN** it prints `[]`, as HA keeps such sensors out of the logbook

### Requirement: Runs of an automation or script
`hactl traces <id>` SHALL print the runs HA stored for an `automation` or `script` entity ID as a JSON array, oldest first, each with `run`, `start`, `state` and the summary fields HA gives, such as `trigger` and `error`. Another ID SHALL fail with `usage_error` before connecting; an unknown entity, or an automation without an `id` (HA keeps no traces for it), SHALL fail with `not_found`. It SHALL NOT change the instance.

#### Scenario: Runs
- **GIVEN** `automation.hall_light` has run twice
- **WHEN** running `hactl traces automation.hall_light`
- **THEN** it prints two runs, the older first

#### Scenario: Other domain
- **WHEN** running `hactl traces light.kitchen`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: One run
`hactl traces <id> <run>` SHALL print that run (`last` meaning the newest) with its `context` and `steps` in order, each step with `path`, `time` and, as recorded, `result`, `error`, `templateErrors` and the variables changed at that step. A step that started a script SHALL have `child` with its entity `id` and `run`. `--summary` SHALL drop step variables. An unknown run SHALL fail with `not_found`.

#### Scenario: Steps
- **GIVEN** a run of `automation.hall_light` passed a condition and called `light.turn_on`
- **WHEN** running `hactl traces automation.hall_light last`
- **THEN** `steps` holds the trigger, the condition and the action, in that order

#### Scenario: Called script
- **GIVEN** an action of the run started `script.notify_all`
- **WHEN** the user reads the run
- **THEN** that step has `child` with `id` `script.notify_all` and the script's `run`

### Requirement: Run behind a context
`hactl traces --event-context <context-id>` SHALL print the automation or script run that produced that HA event context, as `hactl traces <id> <run>` would, respecting `--summary`. Combining it with `<id>` or `<run>` SHALL fail with `usage_error` before connecting, and an unknown context SHALL fail with `not_found`.

#### Scenario: Correlate from the logbook
- **GIVEN** HA maps context `01ABC` to a run of `automation.hall_light`
- **WHEN** running `hactl traces --event-context 01ABC`
- **THEN** it prints that run with its steps and `context` `01ABC`

### Requirement: Stream state changes as NDJSON
`hactl watch` without `--event` SHALL subscribe to `state_changed` on the active context's WebSocket without SSH and write one compact JSON object per line to standard output for each matching change: `{ time, id, from, state, attributes, context, parentContext }`. `attributes` SHALL hold only attributes that changed from the old state to the new state (a removed attribute as `null`), and SHALL be omitted when none changed. Absent fields SHALL be omitted.

#### Scenario: State change line
- **GIVEN** `light.kitchen` changes from `off` to `on` with `brightness` 180
- **WHEN** `hactl watch --entity light.kitchen --count 1` is running
- **THEN** it prints one JSON line with `id: "light.kitchen"`, `from: "off"`, `state: "on"`, `attributes: { "brightness": 180 }`, and `context`, and exits with code 0

### Requirement: Target filters
For `state_changed`, `hactl watch` SHALL accept repeatable `--entity`, `--device`, `--domain`, `--area`, `--floor` and `--label`. Unknown entity, device, area, floor or label ids, and a domain with no entities, SHALL fail with `not_found` before subscribing. Filters SHALL narrow events to the union of covered entities, groups and scenes expanding to their members, resolved once at start. Combining target filters with `--event` SHALL fail with `usage_error` without opening a connection.

#### Scenario: Unknown area filter
- **WHEN** running `hactl watch --area nope`
- **THEN** it fails with `not_found` naming `nope` and prints nothing on standard output

#### Scenario: Target filter with custom event
- **WHEN** running `hactl watch --event call_service --area kitchen`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Arbitrary HA events
With `--event <type>`, `hactl watch` SHALL subscribe to that HA event type and print one JSON line `{ time, event, data, context, parentContext }` per event. HA lets only admin tokens subscribe to event types outside its allowlist, which includes `state_changed`.

#### Scenario: Custom event stream
- **WHEN** running `hactl watch --event automation_triggered --count 1` and an automation fires
- **THEN** it prints one JSON line with `event: "automation_triggered"` and `data`, then exits with code 0

#### Scenario: Event type needs admin
- **GIVEN** the token belongs to a non-admin user
- **WHEN** running `hactl watch --event automation_triggered` and HA refuses the subscription
- **THEN** it fails with `ha_error` saying the event type needs an admin token, before printing any line

### Requirement: Connection loss and closed pipe
While watching, `hactl watch` SHALL keep the WebSocket alive (detecting a silent drop within 60 seconds), exit 0 cleanly if the reader closes standard output, and fail with `unreachable` if HA drops the connection (keeping any lines already printed on standard output). It SHALL NOT reconnect.

#### Scenario: Closed pipe
- **WHEN** the reader of standard output closes the pipe
- **THEN** `hactl watch` exits with code 0 without printing an error

### Requirement: Stopping conditions
`hactl watch` SHALL stop with code 0 after `--count <n>` lines or when a covered entity reaches `--until <state>`; it subscribes first, then prints `{ time, id, state, context }` for an entity already in that state. [CLI timeout](../cli/spec.md#requirement-timeout-durations) `--timeout` SHALL end it with code 0, or `timeout` when `--until` is unmet. `--until` without a state filter or with `--event`, and invalid values, SHALL fail with `usage_error` before connecting.

#### Scenario: Wait until state reached
- **GIVEN** `cover.garage` is `opening` and becomes `open` after 3 seconds
- **WHEN** running `hactl watch --entity cover.garage --until open --timeout 10s`
- **THEN** it prints the `open` state line and exits with code 0

#### Scenario: Already in target state
- **GIVEN** `cover.garage` is already `open`
- **WHEN** running `hactl watch --entity cover.garage --until open`
- **THEN** it prints one line with `id: "cover.garage"` and `state: "open"` and exits with code 0

#### Scenario: Condition timed out
- **GIVEN** `cover.garage` stays `closed`
- **WHEN** running `hactl watch --entity cover.garage --until open --timeout 5s`
- **THEN** it fails with `timeout`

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

### Requirement: History mode guidance
History help SHALL distinguish raw changes, short-term five-minute statistics and hourly or coarser long-term statistics. Explain retention, the default one-hour window, HA-local calendar alignment, possible partial current periods, metric meanings and ID discovery.

#### Scenario: Interpret totals
- **WHEN** reading `hactl history --help` offline
- **THEN** show how to discover IDs with `get statistic` and query consumption with `--metric change` rather than cumulative `sum`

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
Decision outcomes SHALL distinguish `passed`, `failed`, `skipped`, `error` and `unknown`. Require positive evidence for skipping. Do not interpret an absent step, omitted result or missing comparison as false. Include explicit summary limitations for unavailable step data or uninterpretable decisions. Preserve error markers and locations but reserve free-form error messages for the full trace. Help SHALL distinguish an attempted action from proof of its effect.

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

### Requirement: Hourly coverage
Each summary SHALL report `expected`, `recorded`, `missing` and consecutive missing ranges `gaps` with inclusive start and exclusive end. Count only whole Recorder hours contained in the requested window and finished by now. Count each interval once regardless of metric presence. Exclude and identify partial or future intervals separately. Help SHALL distinguish time coverage, metric availability and actual consumption.

#### Scenario: Short and long days
- **WHEN** summarizing a previous HA day spanning a one-hour spring or autumn clock change
- **THEN** expect 23 or 25 hours respectively and distinguish both occurrences of a repeated hour by instant

#### Scenario: Middle gap and open hour
- **WHEN** two consecutive completed hours are absent, a third has a bucket without the selected metric and the current hour is unfinished
- **THEN** report one two-hour gap, count the third as recorded with metric unavailable and do not count the open hour as missing
