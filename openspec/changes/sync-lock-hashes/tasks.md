# Tasks

## 1. Lock format

- [ ] 1.1 Parse and write `hactl-lock.json` as `{ kind: { id: sha256 } }`, failing with `config_error` on the old array form, invalid IDs or hashes; verify the "Lock file" scenarios in `tests/git-sync.test.ts`
- [ ] 1.2 Add one helper that returns an item's lock hash from a live read and one from a workspace file (via the adapter's `prepare`, or the local manifest for a component); verify with a test that pulls then pushes every kind and gets only no-ops

## 2. Pull

- [ ] 2.1 Leave a file that matches live untouched and record the hash; verify "Comment survives a pull" byte-for-byte and "Reformatted file"
- [ ] 2.2 Skip files with local edits in a bare pull (including items gone from HA), report `{ pulled, removed, skipped }`, and fail a targeted pull with `conflict`; add `--force`; verify the "Pull one item" and "Pull everything managed" scenarios

## 3. Push

- [ ] 3.1 Collect conflicts in preflight (changed, deleted-but-present and changed-then-deleted items), fail with `conflict` naming all of them before writing, and add `--force`; verify the "Push refuses HA-side edits" scenarios
- [ ] 3.2 Record `configHash(desired.form)` after each verified write, and update only the lock for a no-op whose live hash moved; verify "Same edit on both sides" and "Taking over an unlocked item"
- [ ] 3.3 Add `conflict: true` to `push --dry-run` operations push would refuse; verify "Preview a conflict"

## 4. Help and docs

- [ ] 4.1 Rewrite `hactl sync`, `sync pull` and `sync push` help and the `conflict` error description for lock hashes, skipping, `--force` and `.hactl.json`; update the README's sync section; verify "Help explains conflicts" and `npm run check`

## 5. Instance check

- [ ] 5.1 On a local test instance: pull an automation, edit it in the UI and locally, and verify push and pull report `conflict`, `--force` resolves each, and a pull of an unchanged commented file leaves it byte-for-byte

## Workflow follow-up

- Commit the implementation as a breaking change, then archive the change and commit the archive separately.
