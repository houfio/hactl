# Proposal

## Why

A dashboard should be inspectable and safely editable even without a Git workspace. Saving a dashboard replaces its entire body, so a small edit needs the same safeguards as a full replacement.

## What Changes

- Add standalone reads of explicitly named storage-mode Lovelace dashboards.
- Extend guarded `apply` to accept a body or a JSON Patch, show a read-only diff, and verify the saved result.
- Extend standalone `rollback` to restore a private dashboard backup only on the original target and against a reviewed live hash.
- Leave dashboard metadata, frontend resources, YAML-mode dashboards, generated defaults and dashboard/body deletion out of scope.

## Capabilities

### New Capabilities

- `dashboard-commands`: Standalone guarded dashboard reads, edits and restores.

## Impact

Adds a Lovelace adapter over `src/ws.ts`, bounded YAML handling and a patch path. The existing `get`, `apply` and `rollback` effects do not change.
