# activity Specification

## Purpose

Inspect recorded state changes, logbook events and execution traces, correlate activity by event context and watch live events without changing the instance.

## Requirements

### Requirement: Time window
`history` and `logbook` SHALL accept `--since` and `--until` as whole durations before now (`s`, `m`, `h`, `d`) or ISO 8601 dates or timestamps. Dates mean local midnight; timestamps without offsets use local time. The default window is the last hour ending now. Invalid values, a future start or a start at or after the end SHALL fail with `usage_error` before connecting. The end MAY be in the future.

#### Scenario: Duration
- **WHEN** running `hactl logbook --since 2h`
- **THEN** it prints the entries of the last two hours

#### Scenario: Absolute window
- **WHEN** running `hactl logbook --since 2026-01-01T08:00 --until 2026-01-01T09:00`
- **THEN** it prints the entries between those local times

#### Scenario: Unreadable time
- **WHEN** running `hactl logbook --since yesterday`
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
