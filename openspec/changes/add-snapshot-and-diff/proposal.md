# Proposal

## Why

When an AI agent runs a sequence of service calls, reloads an integration, or edits Home Assistant configuration, `hactl call` only reports immediate state changes for one call within a short wait window. No existing Home Assistant CLI or MCP server lets an agent capture a redacted point-in-time baseline and deterministically diff the live instance against it to verify every intended and unintended side effect.

## What Changes

- New `hactl snapshot`: captures a redacted, deterministic JSON snapshot of the active instance's entities, devices, areas, floors and labels (optionally scoped by `--domain`, `--area`, `--floor`, `--label`, `--all`, `--attributes`), printed to standard output or written atomically with `--out <path>`.
- New `hactl diff <snapshot-path>`: compares the live active context against a saved snapshot (or `-` for standard input) using the snapshot's recorded scope, printing only added, removed and changed resources and fields (`{ "changed": false }` when identical), with optional `--exit-code` for scripted assertions.
- Unlike `hactl overview`'s instance summary, a snapshot is a scoped resource baseline for field-level comparison. Both commands only read Home Assistant, require no SSH, and apply shared redaction rules before printing or writing to disk.

## Capabilities

### New Capabilities
- `snapshots`: point-in-time redacted instance snapshots and live structural diffing (`hactl snapshot`, `hactl diff`).

### Modified Capabilities
- `queries`: list `snapshot` and `diff` among the read-only commands in root `--help`.
- `redaction`: cover `snapshot` files/stdout and `diff` outputs under the shared redaction guarantee.

## Impact

- New commands: `src/commands/snapshot.ts`, `src/commands/diff.ts`, plus shared snapshot schema and structural diff engine (`src/snapshot.ts`), registered in `src/app.ts`.
- Reuses `readHa`, `toEntities`, `toDevices`, `toAreas`, `toFloors`, `toLabels`, `redactData`, and atomic file writing from `src/json-file.ts`.
- Root `--help`, `snapshot --help`, `diff --help`; unit tests in `tests/snapshot.test.ts`.
- No new dependencies.
