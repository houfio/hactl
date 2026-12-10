# Tasks

## 1. Remote removal primitive

- [x] 1.1 Extend the write script with a validated removal list (moves first, then `rm -f`, `removed <path>` lines, empty-folder cleanup treating `__pycache__`-only folders as empty) and a purge mode that ends with `rmdir` of the component folder. Verify with test-double tests for the generated inputs and exit-code handling, paths outside the live manifest refused before connecting, and by executing the generated scripts in a BusyBox container on the local podman instance for removals, nested folders, purge and a guard mismatch that removes nothing.
- [x] 1.2 Make `pushComponent` fetch and back up removed files, pass removals and purge to the script, and classify removed files as verified, unknown or untouched. Verify with tests for a verified removal, an interrupted removal, no read-back, and the active token in a removed file refusing before any write.

## 2. Components push and rollback

- [x] 2.1 Add `--remove-missing` to `components push`: dry run and result list `removed`; without it the refusal names the flag; `--if-absent` with it and an empty source fail with `usage_error` before connecting. Update `components push --help`. Verify with command tests and the CLI help test.
- [x] 2.2 Confirm rollback restores removed files from a `--remove-missing` backup and update `rollback --help` wording. Verify with a rollback test for a removed file.

## 3. Sync

- [x] 3.1 Replace the omitted-file block with a local-only update that lists `removed`, and save removed files in the component preimage. Verify with tests for a removed module, a file edited in HA (divergent) and an interrupted removal that keeps the baseline.
- [x] 3.2 Turn a baselined component without an entry into a prune of the whole folder, blocked while an integration entry for the domain exists and rechecked before dispatch; mark the verified prune `restartRequired` and forget the baseline. Verify with tests for a prune, an existing entry, an entry appearing after the plan, and HA no longer having the folder.
- [x] 3.3 Update the `sync` overview and `sync plan --help`: component files are removed, whole components are pruned, the integration-entry block, YAML setup not detected, and HA-side component deletions are still not imported. Verify the help text in the CLI help test.

## 4. Verification

- [x] 4.1 Run `npm run check` and `openspec validate prune-component-files --strict`, and run `components push --remove-missing` and a sync component removal and prune end to end against a BusyBox container on the local podman instance through a test-only SSH stand-in, without changing product code for it.

## Workflow follow-up

- Implement and archive `prune-owned-resources` first.
- Commit the implementation, then archive the change and commit the archive separately.
