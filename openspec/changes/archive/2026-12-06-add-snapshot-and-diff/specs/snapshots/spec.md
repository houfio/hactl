# snapshots Specification

## Purpose

Lets a person or AI agent capture a redacted point-in-time baseline of a Home Assistant instance and deterministically diff the live instance against it to verify before/after effects, without changing the instance.

## ADDED Requirements

### Requirement: Capture an instance snapshot
`hactl snapshot` SHALL read from the active context over WebSocket without SSH and produce a JSON snapshot `{ schemaVersion: 1, capturedAt, scope, entities, devices, areas, floors, labels }`, sorted by `id` and redacted under the shared rules. Without `--out`, it SHALL print the snapshot to standard output; with `--out <path>`, it SHALL write the file atomically and print `{ "path": "<path>", "counts": { ... } }` to standard output.

#### Scenario: Snapshot to stdout
- **WHEN** the user runs `hactl snapshot`
- **THEN** it prints a redacted JSON snapshot object with `schemaVersion: 1`, `capturedAt`, `entities`, `devices`, `areas`, `floors` and `labels`

#### Scenario: Snapshot to file
- **WHEN** the user runs `hactl snapshot --out /tmp/before.json`
- **THEN** `/tmp/before.json` is written atomically with the redacted snapshot and stdout prints `{ "path": "/tmp/before.json", "counts": { ... } }`

### Requirement: Scoped snapshots
`hactl snapshot` SHALL accept `--domain`, `--area`, `--floor`, `--label`, `--all` (include every registry-only entity, matching `get entities --all`) and `--attributes` (include redacted entity attributes; omitted by default to keep snapshots compact), recording the active scope in `scope` so `hactl diff` automatically applies the same scope. Unknown `--area`, `--floor` or `--label` ids SHALL fail with `not_found`.

#### Scenario: Area-scoped snapshot
- **WHEN** the user runs `hactl snapshot --area kitchen`
- **THEN** `scope` records `{ "area": "kitchen" }` and `entities`/`devices` include only items in `kitchen`

### Requirement: Diff live instance against a snapshot
`hactl diff <path>` (`-` for stdin) SHALL validate the snapshot before connecting, fetch the live context with the snapshot's `scope`, and print `{ changed, entities, devices, areas, floors, labels }` omitting empty sections and listing non-empty `added`, `removed`, and `changed` (`{ id, changes }`). Identical state prints `{ "changed": false }`; invalid snapshot files fail with `usage_error`.

#### Scenario: No changes
- **GIVEN** nothing changed since `/tmp/before.json` was captured
- **WHEN** the user runs `hactl diff /tmp/before.json`
- **THEN** it prints `{ "changed": false }` and exits with code 0

#### Scenario: State and attribute changed
- **GIVEN** `light.kitchen` was `off` in `/tmp/before.json` and is now `on`
- **WHEN** the user runs `hactl diff /tmp/before.json`
- **THEN** it prints `changed: true` with `entities.changed` containing `light.kitchen` and `state: { "before": "off", "after": "on" }`

#### Scenario: Invalid snapshot file
- **WHEN** the user runs `hactl diff /tmp/not-json.txt`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Diff exit code option
With `--exit-code`, `hactl diff` SHALL print diff JSON to stdout and exit 0 for no drift or 2 for drift. Status 2 is not an error. CLI failures SHALL retain their standard statuses: 251 for an unknown command, 252 for bad flags or arguments, and 1 for runtime failures, with the error on stderr.

#### Scenario: Scripted assertion detects drift
- **GIVEN** an entity changed since the snapshot
- **WHEN** the user runs `hactl diff /tmp/before.json --exit-code`
- **THEN** it prints the diff JSON to stdout, leaves stderr empty, and exits with code 2

### Requirement: Self-describing help
`hactl snapshot --help` and `hactl diff --help` SHALL describe all flags, `-` stdin support, the snapshot schema, default attribute omission, `--exit-code`, shared redaction and its limits, and that neither command changes HA. Snapshot help SHALL distinguish the scoped comparison baseline from `hactl overview`'s summary.

#### Scenario: Help
- **WHEN** the user runs `hactl diff --help`
- **THEN** it describes `<path>`, `-`, `--exit-code`, the diff JSON shape, and that it only reads from HA
