# Design

## Context

At `da9acfe`, tracked TypeScript totals 12,531 lines in 99 source files and 9,238 lines in 31 test files including helpers. The last full run reported 521 tests. These are comparison points, not targets. Repeated production code is mostly short; the larger opportunity is reducing the number of concepts needed to change a resource or understand a failing test.

## Goals / Non-Goals

**Goals:** Make ordinary changes local, remove duplicate decisions and keep tests that catch plausible regressions or materially improve diagnosis.

**Non-Goals:** No generic framework, blanket merging of small files, replacement parser, new tooling or permanent test inventory. No relaxing help, type, import-direction or safety guarantees. Do not compress formatting or combine unrelated cases to improve counts.

## Decisions

### Establish an equivalent behavioural reference first

The 17 active specifications contain 133 requirements, 324 scenarios and 20,294 whitespace-delimited words. Review all of them, but edit only where clarity improves. Keep archives as historical records.

Give each shared rule one owner. For example, keep general help content in the CLI Help requirement and ordering in Examples before reference. Follow history's link to logbook for shared window semantics rather than repeating defaults. Keep local exceptions explicit. Use tables when they make combinations easier to check, especially precedence and conflicts. Do not collapse targeted pull failures, bare pull skips and occupied rename destinations into one force rule.

Compare each edited requirement and scenario against its original in Git, including defaults, negative guarantees, conditions, exact outputs and examples that add obligations. Retain at least one meaningful scenario per requirement. Check links after heading changes. If the original, tests and implementation disagree, flag the discrepancy and leave the disputed rule intact. Strict validation checks structure, not equivalence.

Commit the verified editorial changes before editing application code. Then run the original suite against the refactor before pruning tests. This keeps an independent reference at each phase without a second change or archive.

### Review tests before pruning

Review every suite, including generated cases, helpers and type assertions. For each test identify a plausible fault, what would fail and whether a cheaper existing test already detects it. Judge overlapping tests by the distinct boundary they exercise, not by the number of lines they share.

| Decision | Criterion | Example |
| --- | --- | --- |
| Delete | Cannot detect a production change, or adds no distinct fault detection or diagnostic value | Comparing two literal `integration` values in `operations.test.ts`; retain the negative type checks |
| Consolidate | Multiple tests cover the same contract with scattered assertions | Move unique sync help facts out of `git-sync.test.ts` into offline help coverage; avoid starting fake HA for documentation |
| Replace | A meaningful failure would pass unnoticed, or harmless copy edits cause failures | Check which effect group contains `restart`, not just whether its name appears in root help |
| Keep | A distinct observable contract, boundary, historical failure or high-consequence edge case | Direct planning checks for same-push references versus CLI checks that preview touches neither HA nor disk |

Prefer one decisive assertion over collections of keyword matches. Keep required ordering (preview before write), not incidental paragraph order. Check expected outcomes independently of production helpers: retain representative literal paths, IDs, hashes and output shapes where generated expectations could repeat a bug. Keep per-route enumeration for offline access and parser acceptance; remove duplicate invocations where the same page is already available. Keep separate cases when failure names distinguish real scenarios.

Run existing tests against refactored behaviour before removing redundant coverage. For a disputed deletion, identify the surviving check or demonstrate it detects the relevant fault using a reversible local change against fakes. For a false-positive test, demonstrate the strengthened test fails on the wrong behaviour. Do not commit deliberate faults. Report representative deletions, replacements and retained overlaps, not a ledger for every test.

### Simplify only where the replacement is clearer

- **Resources:** Share common fields between `KindDefinition` and `Kind`. Compare a simpler binding against `withReader`; retain the visitor if an alternative loses the filter/reader pairing or requires broader casts. Keep Stricli in adapters and resource hooks in kinds. Derive lookups from registered definitions, retaining literal names, collision checks and distinct get, lock and dependency orders.
- **CLI:** Use existing CLI flag modules for identical time windows and positive-integer parsing, preserving flag-specific errors. Share repeated target declarations only where cardinality, types and semantics agree. History limits per entity; logbook limits globally. Boolean list counts differ from numeric watch counts.
- **Workspace:** Share folder inspection between scanning and pulling. Scans skip missing folders; pulls need the prospective path. Preserve sorted failures, symlink rejection and distinctions between missing, unreadable and invalid inputs. Consolidate repeated input error translation without swallowing unrelated errors.
- **Normalization:** Map integration list and single-entry fields once where equivalent. Keep endpoint-specific schemas, including nullable fields, distinct. Verify omitted fields and the exact hash input, not just equality between two callers of the same mapper.
- **Modules:** Remove exports without consumers after checking imports, tests and build entry points. Keep small operations that enforce preconditions, own a session or shape results. Merge only where navigation and dependencies improve. Keep interruption, cleanup and verification logic explicit.
- **Fixtures:** Start with repeated entity rename setup and divergent edit cases in `git-sync.test.ts`. Share setup, not the action or expected outcome. Keep the initial on-disk state, triggering change and assertions visible. Remove helpers made unused by pruning.

### Project guidance

Include specification economy: describe observable behaviour, define shared rules once, keep distinct scenarios and explicit safety guarantees, and prefer clear structure over word-count goals. Refactors alone do not justify changing behavioural requirements.

Add a short section to `AGENTS.md`: prefer simple local code; justify abstractions by duplication, invariants or independent responsibilities; avoid speculative helpers or files for symmetry; aim for neutral or negative source growth in refactors and explain significant increases. Keep tests for distinct regressions, not implementation mirrors. Report source and test deltas separately after substantial changes. No hard quotas.

## Risks / Trade-offs

- Shared code can erase differences in HA payloads, flags or filesystem failures. Preserve separate branches where they express policy, and test representative differences at the public boundary.
- Removing tests while refactoring can conceal regressions. Use baseline and focused runs, independent expected results, and the full build. Preserve protection for secret handling, streaming shutdown, read-only previews, write ordering, partial failures, retries and version 1 lock compatibility.
- Smaller source can still be harder to read. Reject changes that merely hide complexity in generic machinery, casts, dense syntax or test builders.

## Migration Plan

Use the existing checks and fake transports first. Compare packaged and source behaviour and verify representative live reads and disposable previews without changing HA or existing workspaces. Record unavailable checks honestly. No stored state migration. Keep proposal, implementation and archive separate.
