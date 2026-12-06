# Proposal

## Why

Git review of dashboard layouts is useful, but a dashboard save replaces the whole body and uses a different API and permission model from editor-managed configs.

## What Changes

- After `add-git-sync-workflow` and `add-dashboard-commands` land, extend enrolled workspaces to existing, explicitly named storage-mode Lovelace dashboards.
- Reuse standalone dashboard reads, YAML body handling and guarded saves. Add workspace ownership, three-way comparison and plan-bound deployment of whole bodies.
- Do not manage dashboard metadata, frontend resources, YAML-mode dashboards, generated defaults, or dashboard deletion.

## Capabilities

### New Capabilities

- `git-sync-dashboards`: Storage-dashboard adapter for the Git sync workflow.

## Impact

Connects the standalone Lovelace adapter to the workflow's planner, approval, and recovery. Dashboard editing itself does not require a workspace.
