# Tasks

## 1. Simplify active specifications

- [x] 1.1 Record tracked TypeScript file and line counts separately for source and tests, run the existing suite, and note pre-existing failures before editing.
- [x] 1.2 Count words, requirements and scenarios across all 17 active specs. Review shared rules, terminology, scenario value and cross-references. Exclude archived changes.
- [x] 1.3 Edit active specs for clarity. Consolidate duplicate obligations, use tables where clearer and preserve local exceptions, safety guarantees and distinct examples.
- [x] 1.4 Compare each edited rule and scenario against the original, using unchanged code and tests as cross-checks. Verify links, flag unresolved discrepancies without changing behaviour, run `openspec validate --specs --strict` and commit the editorial changes before touching code.

## 2. Simplify application code

- [x] 2.1 Simplify the resource contracts and get binding where possible without widening types, adding casts or moving framework dependencies into kinds. Verify incompatible filters and unsupported capabilities still fail type checks.
- [x] 2.2 Reduce registry intermediates and redundant lookups. Verify duplicate name detection, route order, lock serialization order, dependency writes and reverse deletion.
- [x] 2.3 Share equivalent CLI window flags and positive-integer validators. Consolidate compatible target definitions only. Verify exact errors, help defaults, count semantics and distinct history/logbook limits.
- [x] 2.4 Consolidate workspace folder inspection and input error translation. Exercise missing folders, wrong types, symlinks, unreadable or invalid inputs and deterministic failures before writes.
- [x] 2.5 Share integration field mapping while retaining endpoint validation and exact canonical hash inputs. Check absent, nullable, disabled and optional fields against independent expectations.
- [x] 2.6 Remove unnecessary exports and pass-throughs. Review small operation modules for actual independent behaviour, retain useful boundaries and explain any proposed simplifications rejected as less clear.
- [x] 2.7 Run the original behavioural suite against the refactor before pruning. Account for any changes to internal test imports and resolve regressions rather than removing failing coverage.

## 3. Prune tests by regression value

Review every suite, generated case and type check for distinct failure detection. Identify duplicates across layers, checks that repeat implementation and misleading tests. Identify independent checks protecting the refactor.

- [x] 3.1 Consolidate CLI, diagnostics and help coverage. Replace command-name presence with effect classification, remove redundant help invocations and keep offline, example parsing, input mode, ordering and failure contracts.
- [x] 3.2 Remove tautologies from operation and registry tests. Review discovery, resource, history, logbook, template and window suites for redundant cases while retaining type exclusions, time boundaries, partial reads and result ordering.
- [x] 3.3 Audit apply, sync and service tests. Remove duplicate scenarios, factor repeated rename and edit setup, retain independent lock, hash, no-write, checkpoint, retry, conflict and verification checks.
- [x] 3.4 Review context, connection, distribution, entry, end-to-end, error, keychain and token tests. Keep distinct selection, redaction, failure ordering and cleanup paths; remove redundant success assertions.
- [x] 3.5 Review remaining suites including streams, traces, restart and archive handling. Preserve cancellation, partial output, timeouts and malformed input protections. Remove unused fixture code and dependencies on fake implementation details.
- [x] 3.6 Demonstrate that a wrong command classification fails the retained test and check disputed overlaps against surviving assertions using isolated fakes. Revert only deliberate local faults. Summarize deletions, replacements and justified overlap.

## 4. Development conventions

- [x] 4.1 Add concise guidance to `AGENTS.md` on specification ownership, meaningful scenarios, code economy and test selection without reduction quotas.

## 5. Independent verification

- [x] 5.1 Run `npm run check`, compare source and bundle for help, normal output and failures, and verify version 1 lock compatibility. Exercise representative read-only discovery and disposable previews, checking for unintended changes.
- [x] 5.2 Strictly validate all active specs and the change. Check the final behaviour against the original obligations, not just the revised wording or retained tests.
- [x] 5.3 Report before/after specification words, requirements and scenarios, source and test file and line counts, tests run and substantive coverage changes. Explain significant growth, remaining complexity and blocked checks. Commit guidance and verification before archiving separately.

## Verification record

Compared with `77ba18c`, source went from 12,531 to 12,422 lines (99 TypeScript files), tests including helpers from 9,238 to 9,070 (31 files), and active specifications from 20,294 to 19,847 words. All 17 specs, 133 requirements and 324 scenarios remain. Tables and numbered rules added 23 lines. Strict validation passed. The original rename wording leaves force handling for edited sources implicit; it was not rewritten to decide that question.

All 521 baseline tests passed again before pruning; only registry iteration changed in the harness. The final `npm run check` passed with 502 tests. Kept the reader visitor and explicit definition type: spreading the full intersection incorrectly admitted a read-only kind, caught by the type tests. Kept direct planning checks alongside CLI side-effect tests.

Offline route checks now also verify apply capabilities. CLI context output covers selection and token states previously repeated in unit tests. A deliberate in-memory misclassification of restart failed exactly the intended check. Added a folder symlink regression for both sync directions. Source and bundle comparisons covered help, usage failures, reads and previews. Disposable workspace checks found no CLI changes to files or lock; the development loader's separate validator cache was excluded by rerunning plain source.
