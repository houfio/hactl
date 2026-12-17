# Tasks

## 1. Shared scope and safe reads

- [ ] 1.1 Extract read-only candidate selection and snapshots for all or one item. Test locked removals, new files, singletons, missing roots, symlinks and busy workspaces without creating a guard or lock.
- [ ] 1.2 Share kind-owned file preparation and planned target lookup. Run existing full-push tests and verify unchanged consumers, pending providers and lazy Recorder reads survive the refactor.

## 2. Reverse dependency evidence

- [ ] 2.1 Add local document adapters and bounded package YAML inspection with paths and line mapping. Test new, unchanged and deleted files, opaque tags, aliases and multiline scalars; verify no secret or include resolution.
- [ ] 2.2 Recognize static template calls and state accesses without evaluation. Test quoting, comments, raw blocks, nested expressions, constructed IDs and unsupported syntax; assert no guessed IDs or leaked source.
- [ ] 2.3 Return sorted evidence and coverage from `related --references`, optionally reading deployed packages. Test configured, absent, unsupported and failing SSH sources, empty results and deduplication. Verify existing deployed check and search scope stays unchanged.
- [ ] 2.4 Wire `related --references --workspace` and update help for both sources and the new response. Test divergent local and deployed results, offline argument errors and credential-free local inspection.

## 3. Whole-workspace reports

- [ ] 3.1 Collect per-candidate parse, identity, conflict and native validation findings without executing writes. Test multiple concurrent faults, root and field locations, deterministic order, fatal read failures and unchanged push failure behaviour.
- [ ] 3.2 Evaluate requested references against intended state and classify blocked and activation-only checks. Test a removed helper referenced by an unchanged dashboard, a new or invalid provider, and a removed consumer.
- [ ] 3.3 Expose `check --workspace` with references, strict mode and help. Assert JSON and stderr contracts, deferred-only success, no deployed YAML substitution, no workspace mutations and unchanged deployed invocation.

## 4. Targeted deployment

- [ ] 4.1 Wire exact `sync push` selectors and help using pull identity rules. Test singleton and collection arity, unsupported kinds, unknown items, no-op adoption and safe preview of a locked deletion.
- [ ] 4.2 Limit preflight and providers to selected items. Verify unrelated malformed files and conflicts are ignored, an absent unpushed dependency blocks writing and unselected deletions do not hide live targets.
- [ ] 4.3 Reuse guarded execution and checkpoints. Test protected removals, takeover, registry renames, drift, writer contention and read-back failures; verify unrelated HA items and lock entries remain identical.

## 5. Workflow verification

- [ ] 5.1 Run `npm run check` and `openspec validate strengthen-configuration-workflows --strict`. Walk built help from `check`, `related` and `sync push` and confirm each scope and its limits are discoverable.
- [ ] 5.2 Exercise a disposable HA and isolated workspace with an unchanged consumer and an unrelated conflict. Compare whole validation, selected preview, one verified targeted write and lock diff. Keep real installations read-only.
