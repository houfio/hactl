# snapshots Specification

## Purpose

Lets a person or AI agent capture a redacted point-in-time baseline of a Home Assistant instance and deterministically diff the live instance against it to verify before/after effects, without changing the instance.

## Requirements

### Requirement: Capture an instance snapshot
`hactl snapshot` SHALL read the active context over WebSocket without SSH and produce redacted JSON `{ schemaVersion: 3, capturedAt, targetFingerprint, scope, entities, devices, areas, floors, labels, configEntries }` with lists sorted by ID. It SHALL print the snapshot to stdout unless `--out <path>` is supplied, in which case it SHALL write atomically and print `{ path, counts }`. Help SHALL distinguish this scoped comparison baseline from `hactl overview`'s summary.

#### Scenario: Snapshot to stdout
- **WHEN** the user runs `hactl snapshot`
- **THEN** it prints a redacted version-3 snapshot that contains capture time, target fingerprint, scope and resource lists

#### Scenario: Snapshot to file
- **WHEN** the user runs `hactl snapshot --out /tmp/before.json`
- **THEN** it atomically writes the snapshot and prints its path and counts

### Requirement: Scoped snapshots
`hactl snapshot` SHALL accept `--domain`, `--area`, `--floor` and `--label` (one value each, filtering entities as `hactl get entities` does, all applying together), `--all` (include every registry-only entity) and `--attributes` (include redacted entity attributes, omitted by default), recording the given flags in `scope` so `hactl diff` applies the same scope. Unknown `--area`, `--floor` or `--label` ids SHALL fail with `not_found`.

#### Scenario: Area-scoped snapshot
- **WHEN** the user runs `hactl snapshot --area kitchen`
- **THEN** `scope` records `{ "area": "kitchen" }` and `entities`/`devices` include only items in `kitchen`

### Requirement: Scope contents
A scoped snapshot SHALL hold the devices of its entities, the areas of those entities and devices and the floors of those areas, the labels on any of them, the config entries of its entities and devices, and the scope's own area, floor or label. An unscoped snapshot SHALL hold every device, area, floor, label and config entry.

#### Scenario: Floor through an area
- **GIVEN** `light.kitchen` is in area `kitchen` on floor `ground`
- **WHEN** the user runs `hactl snapshot --area kitchen`
- **THEN** `floors` holds `ground`

#### Scenario: Config entry through an entity
- **GIVEN** `light.kitchen` belongs to a `hue` config entry
- **WHEN** the user runs `hactl snapshot --area kitchen`
- **THEN** `configEntries` holds that entry

### Requirement: Diff live instance against a snapshot
`hactl diff <path>` (`-` for stdin) SHALL reject invalid, missing and other-schema-version snapshots with `usage_error` before connecting. It SHALL fetch the active context under the recorded scope and print `{ changed, entities, devices, areas, floors, labels, configEntries }`, omitting empty sections and listing non-empty `added` and `removed` (full items) and `changed` (`{ id, changes }`). Identical state prints `{ "changed": false }`.

#### Scenario: No changes
- **WHEN** a valid snapshot matches both the target and live state
- **THEN** diff prints `{ "changed": false }` and exits with code 0

#### Scenario: State and attribute changed
- **WHEN** a resource's live state or captured attribute differs
- **THEN** diff reports the before and after field values

#### Scenario: Invalid snapshot file
- **WHEN** the snapshot is malformed, missing or of another schema version
- **THEN** diff fails with `usage_error` without opening a connection

#### Scenario: Integration deleted
- **WHEN** a config entry captured in the snapshot was deleted with `hactl integration delete`
- **THEN** diff lists it under `configEntries.removed`

### Requirement: Snapshot target provenance
`targetFingerprint` SHALL be a deterministic fingerprint of the selected context name and normalized URL, storing neither raw field nor credentials. Diff SHALL validate this field and fail with `conflict` before contacting HA when the current target differs, unless `--cross-instance` is supplied. Provenance SHALL NOT count as a changed field.

#### Scenario: Wrong current target
- **GIVEN** a snapshot was captured against a different named context or URL
- **WHEN** diff runs without `--cross-instance`
- **THEN** it fails with `conflict` before contacting HA

#### Scenario: Deliberate comparison
- **WHEN** a valid version-3 snapshot is diffed against a different target with `--cross-instance`
- **THEN** the normal scoped resource diff runs and reports resource changes only

### Requirement: Field changes
In a diff, `changes` SHALL map each changed field to `{ before, after }`, leaving out the side where the field is absent, with entity attributes listed one by one as `attributes.<key>`. `capturedAt` SHALL NOT be compared, and entities record no last-changed time, so restarts and touch-only updates show no change.

#### Scenario: Attribute changed
- **GIVEN** `/tmp/before.json` was captured with `--attributes` while `light.kitchen` had `brightness` 64, and it has 200
- **WHEN** the user runs `hactl diff /tmp/before.json`
- **THEN** `entities.changed` holds `light.kitchen` with `attributes.brightness: { "before": 64, "after": 200 }`

### Requirement: Diff exit code option
With `--exit-code`, `hactl diff` SHALL print diff JSON to stdout and exit 0 for no drift or 2 for drift. Status 2 is not an error. CLI failures SHALL retain their standard statuses: 251 for an unknown command, 252 for bad flags or arguments, and 1 for runtime failures, with the error on stderr.

#### Scenario: Scripted assertion detects drift
- **GIVEN** an entity changed since the snapshot
- **WHEN** the user runs `hactl diff /tmp/before.json --exit-code`
- **THEN** it prints the diff JSON to stdout, leaves stderr empty, and exits with code 2

### Requirement: Snapshot item fields
Snapshot items SHALL carry these fields when set: entities `id`, `name`, `state`, `area`, `areaFrom`, `device`, `integration`, `disabled`, `labels`, `aliases`, `hidden`, `icon`; devices `id`, `name`, `area`, `manufacturer`, `model`, `integrations`, `labels`, `disabled`, `via`, `entryType`; areas `id`, `name`, `floor`, `labels`, `aliases`, `icon`; floors and labels their `get` single-item fields; config entries `id`, `domain`, `title`, `state`, `disabled`.

#### Scenario: Alias added through the registry
- **WHEN** `hactl registry entity update light.kitchen --alias Worktop` runs after the snapshot
- **THEN** diff reports `aliases` with its before and after values for `light.kitchen`

#### Scenario: Area icon changed
- **WHEN** an area's icon is changed after the snapshot
- **THEN** diff reports that area's `icon` with its before and after values
