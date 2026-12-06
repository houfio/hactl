# Proposal

## Why

Git review should cover explicitly owned custom-component trees without creating a second SSH deployment interface or letting a repository choose the remote target.

## What Changes

- After `add-git-sync-workflow` and `add-custom-component-commands` land, add a `custom-component` workspace resource keyed by allowlisted domain.
- Reuse standalone transfer operations inside enrolled adopt, pull, plan and approved apply; add only workspace ownership, three-way reconciliation and journal handling.
- Keep deletion and runtime activation out of scope.

## Capabilities

### New Capabilities

- `git-sync-custom-components`: Enrolled three-way sync of allowlisted custom-component trees.

## Impact

Adds a tree-valued kind to the manifest and planner and connects it to the standalone SSH adapter. Git remains optional for all HA operations.
