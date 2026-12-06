# Proposal

## Why

A before/after diff silently compares the active target even when the snapshot was taken from another context. An unattended verification can therefore report drift for the wrong HA instance.

## What Changes

- **BREAKING:** Record credential-free target provenance in new snapshots, and require a target match by default.
- Provide an explicit cross-instance comparison flag. Do not migrate old snapshots.

## Capabilities

### Modified Capabilities

- `snapshots`: Target provenance and explicit cross-instance comparison.

## Impact

Changes the snapshot schema and the `snapshot` and `diff` commands; leaves runtime configuration sync separate.
