# Proposal

## Why

Git review of dashboard layouts is useful, but a dashboard save replaces the whole body and uses a different API and permission model from editor-managed configs.

## What Changes

- After `add-git-sync-workflow` lands, extend its workspace and guarded sync workflow to existing, explicitly named storage-mode Lovelace dashboards.
- Author local bodies in YAML 1.2; compare and save JSON-compatible data without claiming to preserve formatting or validate rendering.
- Do not manage dashboard metadata, frontend resources, YAML-mode dashboards, generated defaults, or dashboard deletion.

## Capabilities

### New Capabilities

- `git-sync-dashboards`: Storage-dashboard adapter for the Git sync workflow.

## Impact

Adds a bounded YAML parser and a Lovelace adapter over `src/ws.ts`; reuses the planner, approval and recovery from `add-git-sync-workflow`.
