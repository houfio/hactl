# Proposal

## Why

An entity document containing only an area currently keeps aliases under `apply` but clears them under `sync push`. The same file should produce the same managed resource regardless of the command or prior state.

## What Changes

- Establish one rule for file-based writes: make the resource look like the document. Keep HA-owned fields outside that contract.
- **BREAKING**: standalone area, floor, label, entity and device writes stop inheriting omitted metadata. Require names on named registry records. Show every reset in previews, including when renaming an entity.
- Export a writable JSON document via `get <plural> <id> --config` without a workspace. Document export, edit and preview before upgrading scripts. No merge flag or lock migration.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `apply`: desired-state contract, registry defaults, required fields and identity.
- `git-sync`: reference the same contract without allowing entity renames in files.
- `cli`: editable export and safe replacement examples.

## Impact

Registry normalization and write planning, help, examples, tests and release notes. Preserve v1 hashes for unchanged exports, standalone rename support, deletion rules, reference checks and verified writes. Land before `add-energy-preferences` and `add-config-entry-helpers`.
