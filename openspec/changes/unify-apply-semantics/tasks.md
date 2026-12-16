# Tasks

## 1. Establish replacement semantics

- [ ] 1.1 Inventory writable fields, HA-owned fields, defaults and required values per file kind. Identify tests, examples and scripts that currently rely on partial writes.
- [ ] 1.2 Replace registry live merging and sync-only default filling with one kind-owned normalization path. Require names on areas, floors and labels, and preserve sync-only `entityId` rejection.
- [ ] 1.3 Derive HA parameters and diffs from the complete desired form. Include resets, preserve non-user restrictions and identity, and fail unsupported changes before writing. Resolve any other inherited managed defaults found in 1.1.

## 2. Verify and communicate the break

- [ ] 2.0 Add editable `get --config` for all document writers, rejecting incompatible modes before connecting. Verify export-to-apply no-ops and isolation from HA-owned fields.
- [ ] 2.1 Replace omission-preserves tests with apply/push parity checks across different starting states. Exercise omitted versus null fields, `{}`, required names, user flags, entity rename previews and unchanged v1 round trips.
- [ ] 2.2 Revise offline help, README and release guidance. Demonstrate export, edit, preview and guarded replacement. Check example parsing and remove partial-update promises.
- [ ] 2.3 Run `npm run check` and strict OpenSpec validation. Verify source/bundle parity and real disposable registry edits, read-back, second-run no-op, unchanged lock format and preserved HA-owned metadata. Record source/test growth and any blocked checks.
