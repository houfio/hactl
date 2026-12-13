# Proposal

## Why

`hactl apply` writes areas, floors, labels and entity and device metadata, but `hactl sync` tracks none of them, so this configuration has no files, no history and no review before it reaches Home Assistant. Entity and device metadata decides how voice assistants and bridges name and group things, and it lives only in HA's registries.

## What Changes

- **BREAKING** The lock becomes `{ "version": 1, "items": { "<kind>": { "<id>": { "hash": "<sha256>" } } } }`, and entity entries also hold `"id"`, the entity's internal registry ID. Locks of another shape or version fail with `config_error` and are not migrated.
- New sync kinds `floor`, `label`, `area`, `device` and `entity` at `floors/<id>.yaml`, `labels/<id>.yaml`, `areas/<id>.yaml`, `devices/<device_id>.yaml` and `entities/<entity_id>.yaml`, each holding what `hactl apply` accepts for its kind. Only IDs in the lock are managed, as for every other kind.
- In sync, registry files describe the whole record: a field a file omits is cleared, so deleting a line clears it in HA. `hactl apply` keeps merging. Entity files cannot hold `entityId`: renames happen in HA or with `hactl apply entity`.
- Sync finds a locked entity by its registry ID first, so a rename made in HA is followed: pull moves the file and lock entry and lists it in a new `renamed` result, and push refuses with `conflict` until it is pulled.
- Push writes in the order floors, labels, areas, helpers, scripts, scenes, automations, devices, entities, dashboards, components, and deletes in the reverse order. Its reference check counts what the items it creates provide (areas, floors, labels, and the entity IDs of helpers and scripts) as known, and what the items it deletes provide as unknown, so deleting a helper or script that a managed file still references now fails.
- When HA creates an area, floor or label under another ID than its file name, push stops and names HA's ID, so the file and its references can be renamed before pushing again.
- Entities and devices are never created or deleted by sync. An entity file for an entity the same push creates (through a helper, script, scene or automation) is checked again right before its write; any other missing entity or device fails before writing. A locked entity or device without a file fails before writing.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `git-sync`: the lock format changes; workspace layout, lock kinds and push order gain the registry kinds; registry files are whole records; push gains reference, assigned-ID and entity and device rules; pull and push follow entity renames made in HA.

## Impact

- Code: `src/kinds/{area,floor,label,device,entity,registry}.ts` (sync specs and hooks), sync order numbers of the existing kinds, `src/commands/sync.ts` (lock format, ID validation, entity lookup, push planning, references, pull renames), `hactl sync` help.
- Tests: `tests/git-sync.test.ts`, using the fake HA registries in `tests/helpers.ts`.
- The dev fixture `scripts/dev-ha.yaml` loads automations, scripts and scenes so entity metadata can be verified against them.
- No change to `hactl apply`. Existing workspaces must re-create their lock with `hactl sync pull <kind> <id>` per item.
