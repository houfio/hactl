# Proposal

## Why

The CLI can inspect the HA registries but cannot maintain the organization or metadata it finds there. Operators need to review and guard those edits without touching HA storage files.

## What Changes

- Add create, update and delete for areas, floors and labels, and update for entity and device metadata.
- Include HA-supported main-entity selection and automatic entity ID assignment, with proposed ID and impact visible before approval.
- Require redacted previews, versioned live preconditions and verification after each write. Do not manage entity/device lifecycles or rewrite dependent configs.

## Capabilities

### New Capabilities

- `registry-mutations`: Standalone guarded organization and metadata changes.

## Impact

Adds `registry` routes over the same authenticated HA registry APIs used by the existing read commands. No SSH or instance storage-file edits.
