# Tasks

## 1. Remove the old engine

- [x] 1.1 Delete `sync enroll|adopt|plan|apply|journal|release`, `src/sync.ts`, `sync-workspace.ts`, `sync-kinds.ts`, `sync-state.ts`, `state-files.ts` and the state folder code with their tests; verify `npm run typecheck` passes and nothing writes under `$XDG_STATE_HOME/hactl`

## 2. Workspace and lock

- [x] 2.1 Implement workspace discovery (kind folders, `.yaml` only, ID from the file stem, component directories, symlink and stray-file refusal) and verify with unit tests for every `config_error` case
- [x] 2.2 Implement `hactl-lock.json` read, strict validation and sorted rewrite, and verify with unit tests

## 3. Pull

- [x] 3.1 Implement `sync pull <kind> <id>` on top of the `get` reads (component mirror included), adding the ID to the lock; verify with tests that HA is not written and a YAML-defined automation fails without writing a file
- [x] 3.2 Implement `sync pull` without arguments: refresh locked IDs and remove files and lock entries for items HA no longer has; verify with tests that unlocked files stay untouched

## 4. Push

- [x] 4.1 Implement operation planning (update, no-op, create, takeover, prune) and `--dry-run` output reusing the `apply` dry-run shape; verify with tests that unmanaged HA items are never read for writes
- [x] 4.2 Implement preflight with predicted helper and script entity IDs and `--allow-unknown-refs`; verify the new-helper-plus-automation scenario and the unknown-reference scenario write nothing on failure
- [x] 4.3 Implement ordered execution through the `apply` adapters with a lock rewrite after each verified operation, stop on first failure, and the `{ operations, restartRequired }` result; verify the failure-halfway scenario in tests

## 5. Help and docs

- [x] 5.1 Write `hactl sync --help`, `sync pull --help` and `sync push --help` (layout, lock, source-of-truth warning, `.hactl.json` recommendation, no `!secret`), update root help classification and README; verify `npm run check` passes
- [x] 5.2 Verify against the dev instance (`npm run dev:up`): pull an automation, a helper, a dashboard and a component into an empty folder, push an edit, a new script referencing a new helper, and a prune, then confirm a second `sync push --dry-run` prints `[]`

## Workflow follow-up

- Commit the implementation, then archive the change and commit the archive separately.
- After archiving, update the Purpose of `openspec/specs/git-sync/spec.md` (wrapper over `get` and `apply` with a lock file) and `openspec/specs/contexts/spec.md` (no state folder).
