# Proposal

## Why

Standalone rollback verifies the target but currently can replace a config that someone edited after the original change. Recovery should not silently lose newer work.

## What Changes

- **BREAKING:** Require an explicit live-state expectation when restoring a standalone apply backup; keep preview read-only.
- Refuse stale restores and distinguish confirmed absence from an unavailable read.

## Capabilities

### Modified Capabilities

- `config-workflows`: Guard rollback with a freshly checked expected state.

## Impact

Changes `src/commands/rollback.ts` and uses editor-config primitives in `src/config-store.ts`. Does not restore sync journal preimages.
