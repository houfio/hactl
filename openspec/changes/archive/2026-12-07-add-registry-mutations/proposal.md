# Proposal

## Why

The CLI can inspect HA's registries but cannot maintain the organization and metadata it finds there. Operators need to review those edits and guard them against concurrent changes, without touching HA's storage files.

## What Changes

- Add `hactl registry <area|floor|label> <create|update|delete>` and `hactl registry <entity|device> update` over HA's registry WebSocket commands.
- Check every referenced floor, area and label before writing: HA stores an unknown floor on an area and silently drops unknown labels.
- Preview automatic entity IDs with HA's read-only `get_automatic_entity_ids`, and show the records a delete clears.
- Require a reviewed `--approve <hash>` bound to the records' modification times, verify by read-back, and print the before and after state instead of keeping local preimage files.
- Out of scope: creating or removing entities and devices, entity options, categories, and rewriting configs that refer to a changed entity ID.

## Capabilities

### New Capabilities

- `registry-mutations`: Standalone guarded organization and metadata changes.

## Impact

Adds a `registry` route group over the authenticated registry APIs that `get` already reads (admin token for writes). No SSH and no local state.
