# Tasks

## 1. Inspection lifetime

- [x] 1.1 Confirm P1 (`consolidate-reference-semantics`) is implemented and verified. Establish the post-P1 baseline using the design fixture, recording command output, request counts by transport, response bytes, timings and source/test size.
- [x] 1.2 Thread one lazy inspection reader through ordinary status, workspace checks, push planning and impact discovery. Remove redundant readers; test identical concurrent queries, distinct filtered queries, failure propagation and isolation between invocations.
- [x] 1.3 Reuse full registry lists in kind-owned lookups, including helper and editor identity resolution. Verify one list per requested registry when doubling managed devices, unchanged entity detail reads where required, and no unrelated reads on targeted operations.
- [x] 1.4 Share dashboard metadata and recovery-mode checks while preserving independent body reads. Test distinct dashboards, missing bodies, recovery mode, permission failures and malformed responses.

## 2. Freshness and package reads

- [x] 2.1 Exercise drift after inspection, forced conflicts, new registrations, deferred references, failed read-back and interrupted checkpoints. Ensure fresh execution reads, unchanged stale-input guards and correct v1 lock progress.
- [x] 2.2 Share verified layout information for package listing and loading. Test at most three SSH calls for one package and N + 2 for N packages. Preserve configuration digest checks, symlink and size limits, changed-file detection, incomplete source coverage and failure without partial results.
- [x] 2.3 Evaluate bounded read-only batching against the simpler guarded approach. Record the decision and skip batching unless it demonstrably reduces cost without added complexity or weaker guarantees.

## 3. Acceptance

- [x] 3.1 Assert at most nine WebSocket application requests for full status and seventeen each for full push preview and workspace reference checking on the design fixture. Verify output and exit parity, no extra targeted reads, and no regression in P1 evidence or coverage.
- [x] 3.2 Run focused suites, `npm run check` and `openspec validate consolidate-inspection-reads --strict`. Verify on disposable HA and through read-only live comparisons. Report before/after counts, bytes, median timings, startup and separate source/test deltas; confirm no real lock, dependency or CLI changes.
