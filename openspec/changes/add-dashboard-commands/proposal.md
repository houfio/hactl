# Proposal

## Why

A dashboard should be inspectable and safely editable without a Git workspace. Saving a dashboard replaces its entire body, so even a small edit needs the safeguards of a full replacement.

## What Changes

- Add `hactl get dashboards [url-path]` for named dashboards from HA's dashboard list, with the body and its canonical hash for storage-mode ones.
- Extend guarded `apply` with a `dashboard` kind taking a YAML body or a JSON Patch, with a read-only diff, a live precondition and read-back.
- Extend `rollback` to restore a private dashboard backup on its original target, against a reviewed live hash.
- Tell a dashboard without a saved body apart from a missing one: HA reports both as `config_not_found`, so the dashboard list decides. Refuse to read or write in recovery mode, where HA hides stored bodies.
- Generalize the redaction and state-folder rules so later changes can add private recovery data without rewriting them.
- Out of scope: the default dashboard, YAML-mode dashboards (read-only), dashboard metadata, frontend resources, and deleting dashboards or bodies.

## Capabilities

### New Capabilities

- `dashboard-commands`: Standalone guarded dashboard reads, edits and restores.

### Modified Capabilities

- `redaction`: Private recovery data defined by each capability.
- `config`: State subfolders defined by each capability.

## Impact

Adds a Lovelace adapter over `src/ws.ts`, a `yaml` parser dependency bundled into the build, bounded patch handling, and dashboard support in `apply` and `rollback`. Existing kinds keep their behavior.
