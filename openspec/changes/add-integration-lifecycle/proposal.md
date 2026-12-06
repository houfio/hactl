# Proposal

## Why

The CLI can report unhealthy config entries but cannot reload them or preview removal. It also lacks a way to find integrations that refer to an entity in their settings rather than own it.

## What Changes

- Add config-entry reload and guarded delete with a read-only impact preview.
- Expose HA-indexed references from integration settings in standalone `related` and `search`, separately from integration ownership.
- Keep setup/reconfigure flows, raw settings access and automatic restart out of scope.

## Capabilities

### New Capabilities

- `integration-lifecycle`: Standalone reload and reviewed config-entry removal.

### Modified Capabilities

- `discovery`: Config-entry relationships and search by indexed entity references.

## Impact

Extends the existing authenticated integration diagnostics and discovery APIs without SSH. No integration options or data blobs are exported.
