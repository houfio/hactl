# Proposal

## Why

People and agents can review Home Assistant configuration in Git, but need a way to tell what a commit would change on a particular instance without overwriting newer edits made there. Guarded single-resource apply gives hactl a foundation for that workflow without making it a Git client or a host deployment tool.

## What Changes

- Add `hactl sync` to adopt an explicitly selected live resource into a local workspace, plan against the workspace and live HA, apply an approved plan, and pull selected HA-only changes back to local files for Git review.
- Track owned resource IDs and paths in a versioned manifest. Record the last accepted configuration per target outside Git and use it for three-way comparison. Refuse conflicts and implicit deletes; verify persisted changes and record partial outcomes.
- Support editor-managed automations, scripts, and scenes through the guarded config API and explicitly selected existing storage-mode Lovelace dashboards. Accept YAML 1.2 for local dashboard authoring; save through the Lovelace API, never by writing remote YAML.
- Detect edits made on HA, including host file changes that HA's editor API returns. Do not claim to detect arbitrary, unexposed files or to prove that a persisted edit is active at runtime.
- Leave commits, branches, merges, and pushes to Git. Keep SSH/file deployment, file-backed dashboards, and custom integration deployment out of this change; a bespoke integration can still live alongside the workspace in the same repository.

## Capabilities

### New Capabilities

- `git-sync`: Git-friendly configuration workspace, target-bound baselines, three-way drift handling, and explicit guarded deployment for supported resources.

### Modified Capabilities

- `queries`: add the sync commands to the read/write classification, with only `sync apply` able to change the instance.
- `redaction`: cover sync output and distinguish redacted review artifacts from deployable exports.
- `config`: the state folder also holds sync baselines, plans and journals.

## Impact

- Builds on guarded config apply (`config-workflows`): its config API access, canonical hashes, storage-form comparison, reference checks, YAML-defined ID refusal, backups and read-back. `hactl snapshot` and `hactl diff` remain an independent runtime observation workflow, not a deployment baseline.
- Adds routes in `src/app.ts`, a workspace planner and journal using the private state folder, and a Lovelace adapter over `src/ws.ts`. Adds a YAML parser for local dashboard authoring; no Git or SSH integration needed.
- Adds command help and unit/CLI coverage for scope, drift, redaction, partial failure, and dashboard mode and parsing.
