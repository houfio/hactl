# Tasks

## 1. Establish the post-P2 baseline

- [ ] 1.1 Confirm P1 and P2 are verified. Inventory executable routes, option counts, restrictions, help lengths and source/test size. Audit every advertised option against its observable effect; record additional discrepancies for review rather than expanding scope.
- [ ] 1.2 Capture representative output and request counts with fixed time and inputs for all history and related modes. Include retired statistics, external IDs, missing targets and incomplete local evidence.

## 2. Simplify selection and validation

- [ ] 2.1 Make history summary select hourly statistics. Test default completed hours, explicit windows, repeated metrics, unchanged raw and sample results, and rejection of explicit periods, limits and raw flags with summary.
- [ ] 2.2 Route `related --workspace` directly to offline reverse lookup. Test unsupported kinds, missing credentials, no network or writes, and unchanged native and deployed lookups. Reject both selectors together in either order.
- [ ] 2.3 Gate apply override parsing and kind help on the same typed capability. Test both option positions for all unsupported kinds, including preview, and preserve supported missing-target overrides, failed-read errors and sync behavior.
- [ ] 2.4 For replaced forms assert exit 252, empty stdout and actionable stderr without a connection. Confirm no added aliases or implicit impact scans and unchanged `check`, trace and watch semantics.

## 3. Help and acceptance

- [ ] 3.1 Group options and show valid modes on the specified pages. Update examples, hints and cross-command references. Render every help route offline and check completeness, wrapping, duplicate flags and meaningful separation of overrides from safeguards.
- [ ] 3.2 Compare the baseline: no new routes or option names, four fewer kind-level apply override listings, one fewer required option for each simplified mode and equivalent successful JSON and request counts. Report help length and production/test deltas separately.
- [ ] 3.3 Run focused CLI and workflow tests, `npm run check` and `openspec validate simplify-cli-options --strict`. Verify on disposable HA and read-only live data with fixed bounds; check offline lookup and unchanged workspace locks.
