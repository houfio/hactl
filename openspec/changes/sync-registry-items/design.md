# Design

## Context

Every kind is declared with `defineKind` in `src/kinds/`, and the sync engine only loops over kinds that declare a `sync` spec (`folder`, `order`, optional `item`, `lockHash`, `provides`, and `pull` for directory kinds). Areas, floors, labels, entities and devices already share one write spec (`registryWrite` in `src/kinds/registry.ts`) with file forms and reference extraction. Three Home Assistant behaviours shape the design:

- Area, floor and label creates ignore any requested ID: HA derives it from the name with its own transliterating slugify, adding a suffix when the slug is taken.
- Creating a helper, script, scene or automation registers its entity by the time the write returns. Script and helper entity IDs follow their config ID; automation and scene entity IDs follow the alias or name.
- Renaming an entity changes its entity ID but not its internal registry ID; the helper or config behind it keeps its own ID.

## Goals / Non-Goals

**Goals:**
- Keep entity and device metadata, and the areas, floors and labels it refers to, in the workspace with the same pull, push and conflict rules as the other kinds.
- Keep entity files named after the current entity ID, including after renames made in HA.

**Non-Goals:**
- Updating references after a rename or an assigned ID: `apply` does not either.
- Renaming entities or choosing area, floor or label IDs from the workspace.
- Pulling all entities or devices at once.

## Decisions

- **Folders at the top level** (`floors/`, `labels/`, `areas/`, `devices/`, `entities/`), like every other kind. Alternative: a `registry/` parent; rejected because no other kind nests.
- **Write order** by renumbering the kinds' `sync.order`: floor, label, area, helper, script, scene, automation, device, entity, dashboard, component. Floors and labels come before areas that reference them, and entities after every kind that creates entities. Deletes run in reverse, so entity updates that drop an area run before the area's delete.
- **File IDs.** Entity files must match the entity ID pattern; area, floor, label and device files use the generic ID check. Device files use the device ID: it is opaque but the only stable identifier, and `hactl get devices` maps it to a name. Alternatives: a name chosen at first pull and recorded in the lock, or a name plus the ID; rejected because the first makes the lock the only map from file to device, and the second adds a label that drifts from the device's name.
- **Versioned lock with object entries.** `{ "version": 1, "items": { kind: { id: { "hash" } } } }`, with `"id"` added for entities. The version lets a lock from another hactl fail with a clear `config_error`, since locks are never migrated, and object entries let every kind gain per-item fields without another format change. Entries stay keyed by kind and ID: the map rules out duplicates, matches how push and pull look items up, and keeps one sorted line per item for Git. Alternatives: a list of `{ type, file, sha256 }` parts (needs duplicate checks and is rebuilt into the same map), or a separate `entityIds` map (each entity in two places).
- **Registry files are whole records in sync.** Before `prepare`, sync fills every field a registry file omits with its cleared value (`null`, or `[]` for lists), so `apply`'s merge sees an explicit clear. Pulled files omit exactly the cleared fields, so pull then push stays a no-op. `hactl apply` keeps merging, which suits one-off edits. Alternative: keep the merge in sync; rejected because deleting a line would silently do nothing.
- **No renames from the workspace; pull follows HA.** An `entityId` in a sync file is `config_error`. Renames happen in HA or with `apply entity`, and pull moves the file. This keeps push from ever writing workspace files: pull writes the workspace, push writes HA and the lock. Alternative: push renames and moves the file; rejected because it needs file moves, target checks and a pending-rename edit rule for a rare, one-off operation whose references HA does not update anyway.
- **Entity lookup: registry ID first, then entity ID.** The registry ID survives renames but is specific to one instance and lost when an integration re-registers its entities. Looking it up first follows renames even when a new entity took the old entity ID; falling back to the entity ID covers another instance and re-registration. Sync reads the entity by entity ID as now, and reads the registry list only when that entity is missing or carries another registry ID. Every pull and verified push records the current registry ID.
- **A UI rename is followed by pull, refused by push.** Pull moves the file and lock entry, then refreshes the item normally. Push cannot apply a file to an entity whose ID changed under it, so the conflict holds even with `--force` until a pull moves the file.
- **Assigned IDs stop the push.** When an area, floor or label create returns another ID than the file's, push stops with `ha_error` naming both, as helper creates already do, because later operations may refer to the file's ID. Nothing is moved or locked: after the user renames the file, the next push takes over the existing item as a no-op. Alternative: predict HA's slug before creating; rejected because HA transliterates and suffixes.
- **Pending entities.** When planning an unlocked entity file finds no entity and the push creates a helper, script, scene or automation, push records the operation as pending instead of failing. It parses the file and checks references before the first write as usual, and plans it again right before its write; if the entity is still absent, that write fails like any other. The dry-run preview shows it as an `update` with `pending: true` and a diff from an empty item. Without this the push could never create the helper, since a failed pre-write check writes nothing. Alternative: predict which entity IDs a push creates; rejected because automation and scene entity IDs follow their names.
- **Entities and devices are never deleted by sync.** A locked entity or device without a file fails before any write with `config_error`; orphaned entities are removed with `hactl apply entity --delete`. A locked ID with a file that HA no longer has is a conflict, matching the other kinds, instead of the `not_found` `planApply` gives kinds that cannot be created. An item gone on both sides only drops its lock entry.
- **References.** One rule over the kinds' `sync.provides`: what a create provides joins the known sets, what a delete provides leaves them. Areas, floors and labels provide their own ID; helpers and scripts keep providing their entity ID, so deleting one that a managed file still references now fails too. That keeps a managed file from pointing at an item the same push deletes, so a delete never silently changes another managed item behind its lock hash.
- **Unregistered entities.** A targeted entity pull that finds no registry entry fails with `not_found` and hints that only entities with a unique ID have registry metadata.

## Risks / Trade-offs

- [A rename leaves workspace references to the old entity ID] → Pull lists it in `renamed`, so the stale references are easy to find; updating them stays the user's edit.
- [The file form drops the placeholder HA can keep in an entity's aliases, so any write that sets aliases removes it] → Verified on HA 2026.12: exposing an entity to a voice assistant stores `"{name}"` as a literal entry in the entity's `aliases` (pull writes it quoted, like any alias), and a synced `aliases` edit replaces the whole list, removing it.
- [Registry timing differs for some integration] → Verified on HA 2026.12: a helper's entity registers on create, while an automation's registers only once HA loads `automations.yaml`, which the editor's create triggers only when the configuration includes that file, so a pending entity can stay absent past its create — it then fails with the usual completed-operation count, and the push can be rerun.

## Migration Plan

None. Locks without `version: 1` fail with `config_error`; re-create the lock with `hactl sync pull <kind> <id>` per item.
