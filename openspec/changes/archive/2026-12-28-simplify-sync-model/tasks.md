# Tasks

## 1. Describe changes once

- [x] 1.1 Replace the status words with a shared description of `local`, `remote`, `same` and renames. Test every combination of base, local and live, including absence on either side and a missing lock entry.
- [x] 1.2 Print it in `sync status`, including `--all`, `--unmanaged`, renames and items that need SSH. Update status help and verify it with the help tests.

## 2. Send only local changes

- [x] 2.1 Skip items in push that changed only in HA: modified, deleted, renamed and no longer writable. Test each next to an unrelated change that is written, with and without `--force`, and that the lock keeps its base.
- [x] 2.2 Keep refusing changes on both sides, unlocked files that differ and entity renames with local changes. Test that nothing is written, also when other items could be.
- [x] 2.3 Count the live references of skipped items when the push deletes something. Test a refused deletion and that a missing reference in the skipped item itself does not matter.
- [x] 2.4 Use the same rule in `check --workspace`. Test an item that changed only in HA and one that changed on both sides.

## 3. Unify targets and results

- [x] 3.1 Accept `[kind] [ids...]` in status, pull and push. Test several IDs, a kind alone, duplicates, singletons, an unknown ID, a kind without tracked items and that unrelated files are not parsed.
- [x] 3.2 Print the same rows from pull, push and forget for a preview and a run. Test every operation, omitted unchanged items, `restartRequired` on its row, and that a preview followed by a run gives the same operations.
- [x] 3.3 Rewrite the sync help around the table of both sides and remove what it makes obsolete. Verify it with the help tests, and that the root help and the text of `sync pull <kind> --help` match.

## 4. Integration checks

- [x] 4.1 Run `npm run check` and `openspec validate simplify-sync-model --strict` and resolve failures.
- [x] 4.2 On a disposable instance, change one item locally, one in HA and one on both sides. Confirm that status describes them, push sends only the first after the conflict is resolved, pull fetches the second, and that both end clean. Repeat with a deleted item, a renamed entity and `--force`.
