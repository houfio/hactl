# Tasks

## 1. Read and normalize

- [x] 1.1 Confirm `unify-apply-semantics` has landed. Register Energy with typed fixed identity and path metadata. Reject extra IDs and list flags without loosening other kinds' argument checks.
- [x] 1.2 Implement `energy/get_prefs` and canonical file normalization. Distinguish missing prefs, unavailable integration and failed reads. Test unmanaged keys, generated rates, ordered lists and external statistics.

## 2. Write and sync

- [x] 2.1 Implement complete replacement via `energy/save_prefs`. Show removed sources and consumers, guard by hash and verify via fresh read. Test `{}`, invalid input, omission versus `[]`, no-op and rejected or mismatched writes.
- [x] 2.2 Integrate `energy.yaml` with scans, pull, status, forget and push ordering. Enforce the single v1 key, takeover policy, symlink checks and missing-file protection; ignore unrelated root files.

## 3. Verify the user workflow

- [x] 3.1 Update offline help, README and release guidance for the reserved path, scope, omission risks, preserving other lists and rollback. Verify examples and flag errors.
- [x] 3.2 Run `npm run check` and strict OpenSpec validation. Compare source and bundle against disposable HA: initialize, add a consumer, remove a populated section, verify retained data and repeat no-op. Check preview immutability and offline forget; report blocked checks and growth.
