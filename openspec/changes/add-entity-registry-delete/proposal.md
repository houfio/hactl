# Proposal

## Why

Migrations leave entity registry entries behind: an entity whose integration, YAML definition or device no longer provides it stays registered with a restored, unavailable state, and keeps its entity ID taken. hactl can update entity metadata but not remove such an entry, so cleaning up needs HA's UI or a raw WebSocket call without preview, guard or read-back.

## What Changes

- Add `hactl registry entity delete <entity_id>` with the same `--dry-run` / `--if-hash` flow, recheck before writing and read-back as the other registry deletes, using HA's `config/entity_registry/remove`.
- Only orphaned entries can be deleted: entries with a restored state, or with no state and a config entry that is absent or not loaded. Any other entity is refused with `conflict`, because HA could register it again and the removal would only reset its settings. A disabled entity has no state even when it is still provided, so a missing state alone is not enough.
- The preview lists what HA's related search reports for the entity ID (automations, scripts, scenes, groups and others); they are not changed. HA's search does not cover dashboards, so help states that dashboards are not checked.

## Capabilities

### New Capabilities

### Modified Capabilities

- `registry-mutations`: Adds a guarded delete for orphaned entity registry entries.

## Impact

Touches `src/commands/registry.ts` (a new entity delete plan next to the area, floor and label deletes), its help and tests. Uses `config/entity_registry/get`, `config/entity_registry/remove`, the states list, config entries and `search/related`. Device deletes stay out of scope; HA removes devices through their config entries.
