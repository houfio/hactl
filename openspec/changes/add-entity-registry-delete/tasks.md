# Tasks

## 1. Entity delete

- [x] 1.1 Add the entity delete plan: read the entry, refuse anything but an orphan (restored state, or no state with an absent or not-loaded config entry) with `conflict`, hash over the target, operation and the entry's modification time, collect references from `search/related` as `affected`, recheck immediately before `config/entity_registry/remove` and verify absence with `config/entity_registry/get`. Verify with tests for an orphan without state whose config entry is gone, a restored state, a provided entity, a disabled entity of a loaded entry, an unknown entity (`not_found`), a stale hash (`conflict`), references in the preview and a failed absence check (`ha_error`).
- [x] 1.2 Add `delete` to `registry entity` and document the orphan rule, the references and that the entry cannot be recreated by ID in its help. Verify the help text in the CLI help test.

## 2. Verification

- [x] 2.1 On the local test instance, create a leftover entry (remove a YAML-defined automation and restart), preview and delete it, and confirm a provided entity is refused. Run `npm run check` and `openspec validate add-entity-registry-delete --strict`.

## Workflow follow-up

- Commit the implementation, then archive the change and commit the archive separately.
