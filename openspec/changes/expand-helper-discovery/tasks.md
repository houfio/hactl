# Tasks

## 1. Inventory

- [x] 1.1 Add typed filtered entry, manifest and entity source reads. Reuse registry/state data and test classification, missing metadata and read failures without diagnostics or flows.
- [x] 1.2 Join records in the helper kind, preserve storage hashes and support stable detail, filters and counts. Test renamed, disabled, failed, multi-entity and unregistered helpers.
- [x] 1.3 Expose `configEntry` and `supportsOptions` on details. Guard export, writes, sync and reference prediction without changing storage workflows.
- [x] 1.4 Share search fields and all-word matching across global search and collection filters. Verify parity, counts, native ordering and help without adding global helper reads.

## 2. Document and verify

- [x] 2.1 Update help, capability notes and examples. Check navigation from a helper to its entry, entities and supported editing route.
- [x] 2.2 Run `npm run check` and strict OpenSpec validation. Compare source and bundle reads with HA's inventory, record request counts and verify unchanged storage round trips. Mark the output break in the implementation commit.
