# Tasks

## 1. Entity delete

- [ ] 1.1 Add the entity delete plan: read the entry, refuse a live non-restored state with `conflict`, hash over the target, operation and the entry's modification time, collect references from `search/related` as `affected`, recheck immediately before `config/entity_registry/remove` and verify absence with `config/entity_registry/get`. Verify with tests for an orphan without state, a restored state, a provided entity, an unknown entity (`not_found`), a stale hash (`conflict`), references in the preview and a failed absence check (`ha_error`).
- [ ] 1.2 Add `delete` to `registry entity` and document the orphan rule, the references and that the entry cannot be recreated by ID in its help. Verify the help text in the CLI help test.

## 2. Verification

- [ ] 2.1 On the local test instance, create a leftover entry (remove a YAML-defined automation and restart), preview and delete it, and confirm a provided entity is refused. Run `npm run check` and `openspec validate add-entity-registry-delete --strict`.

## Workflow follow-up

- Commit the implementation, then archive the change and commit the archive separately.
