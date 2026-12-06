# Proposal

## Why

People and agents need to review what a Git revision would change on one Home Assistant instance without overwriting newer instance edits.

## What Changes

- Add `hactl sync enroll|adopt|plan|pull|apply|journal` for editor-managed automations, scripts and scenes in an explicitly owned JSON workspace.
- Bind enrollment and private baselines to one checkout and trusted target; bind approval to an exact private plan. Refuse ambiguous absence, implicit deletions and divergent writes.
- Verify persisted changes, record partial outcomes and expose redacted journal inspection. Keep sync preimages private and out of standalone rollback.
- Leave Git commands, SSH/filesystem deployment, Lovelace, automatic rollback, and runtime activation out of scope. Dashboard and custom-component sync are separate dependent changes built on standalone adapters.

## Capabilities

### New Capabilities

- `git-sync`: Explicitly enrolled workspaces, three-way editor-config drift handling and recoverable deployment.

### Modified Capabilities

- `config`: Private state for enrollment, baselines, plans, journals and preimages.
- `queries`: Effect classification for the sync routes.
- `redaction`: Review, export and private preimage boundaries.

## Impact

Reuses guarded config apply's editor REST adapter, config comparison, reference checks and read-back. Adds CLI routes in `src/app.ts` and a shared guarded-write primitive; does not change standalone `--if-hash`. Runtime `snapshot` and `diff` are not deployment baselines.
