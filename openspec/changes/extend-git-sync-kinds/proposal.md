# Proposal

## Why

Git review should also cover dashboard layouts and explicitly allowed custom-component trees, without creating a second way to save a dashboard or deploy files, and without letting a repository choose the remote target.

## What Changes

- After `add-dashboard-commands`, `add-custom-component-commands` and `add-git-sync-workflow` land, add `dashboard` and `custom-component` kinds to sync workspaces.
- Dashboards are keyed by URL path and stored as complete YAML bodies; components are keyed by allowed domain and stored as directory trees.
- Delegate eligibility, reads, comparison and guarded writes to the standalone adapters; add only workspace ownership, three-way planning, plan approval, journaling and private sync preimages.
- Refuse tombstones for both kinds and any plan that would remove live component files. Keep dashboard metadata, YAML-mode dashboards, restarts and config checks out of scope.

## Capabilities

### Modified Capabilities

- `git-sync`: Dashboard and custom-component resource kinds.

## Impact

Adds two kinds to the manifest, planner and journal, connected to the standalone Lovelace and component adapters. Git remains optional for all HA operations.
