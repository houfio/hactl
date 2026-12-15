# Tasks

## 1. Baseline and review

- [ ] 1.1 Record tracked TypeScript file and line counts separately for source and tests, run the existing suite, and note pre-existing failures before editing.
- [ ] 1.2 Review every suite, generated case and type check for distinct failure detection. Identify duplicates across layers, checks that repeat implementation and misleading tests. Identify independent checks protecting the intended refactors.

## 2. Simplify application code

- [ ] 2.1 Simplify the resource contracts and get binding where possible without widening types, adding casts or moving framework dependencies into kinds. Verify incompatible filters and unsupported capabilities still fail type checks.
- [ ] 2.2 Reduce registry intermediates and redundant lookups. Verify duplicate name detection, route order, lock serialization order, dependency writes and reverse deletion.
- [ ] 2.3 Share equivalent CLI window flags and positive-integer validators. Consolidate compatible target definitions only. Verify exact errors, help defaults, count semantics and distinct history/logbook limits.
- [ ] 2.4 Consolidate workspace folder inspection and input error translation. Exercise missing folders, wrong types, symlinks, unreadable or invalid inputs and deterministic failures before writes.
- [ ] 2.5 Share integration field mapping while retaining endpoint validation and exact canonical hash inputs. Check absent, nullable, disabled and optional fields against independent expectations.
- [ ] 2.6 Remove unnecessary exports and pass-throughs. Review small operation modules for actual independent behaviour, retain useful boundaries and explain any proposed simplifications rejected as less clear.
- [ ] 2.7 Run the original behavioural suite against the refactor before pruning. Account for any changes to internal test imports and resolve regressions rather than removing failing coverage.

## 3. Prune tests by regression value

- [ ] 3.1 Consolidate CLI, diagnostics and help coverage. Replace command-name presence with effect classification, remove redundant help invocations and keep offline, example parsing, input mode, ordering and failure contracts.
- [ ] 3.2 Remove tautologies from operation and registry tests. Review discovery, resource, history, logbook, template and window suites for redundant cases while retaining type exclusions, time boundaries, partial reads and result ordering.
- [ ] 3.3 Audit apply, sync and service tests. Remove duplicate scenarios, factor repeated rename and edit setup, retain independent lock, hash, no-write, checkpoint, retry, conflict and verification checks.
- [ ] 3.4 Review context, connection, distribution, entry, end-to-end, error, keychain and token tests. Keep distinct selection, redaction, failure ordering and cleanup paths; remove redundant success assertions.
- [ ] 3.5 Review remaining suites including streams, traces, restart and archive handling. Preserve cancellation, partial output, timeouts and malformed input protections. Remove unused fixture code and dependencies on fake implementation details.
- [ ] 3.6 Demonstrate that a wrong command classification fails the retained test and check disputed overlaps against surviving assertions using isolated fakes. Revert only deliberate local faults. Summarize deletions, replacements and justified overlap.

## 4. Guidance and verification

- [ ] 4.1 Add concise code economy and regression-value guidance to `AGENTS.md`, without size or test-count gates.
- [ ] 4.2 Run `npm run check`, compare source and bundle for help, normal output and failures, and verify version 1 lock compatibility. Exercise representative read-only discovery and disposable previews, checking for unintended changes.
- [ ] 4.3 Report before/after source and test file and line counts, tests run and substantive coverage changes. Explain significant growth or remaining complexity, and note any blocked checks.
