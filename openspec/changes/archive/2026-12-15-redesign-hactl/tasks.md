# Tasks

## 1. Pin observable behaviour and fix misleading guidance

- [x] 1.1 Extend CLI fixtures for missing coverage of no-op hash guards, validation versus reference failures and interrupted pushes. Assert request order, stderr codes, stdout and persisted progress, not implementation calls.
- [x] 1.2 Fix hash-conflict hints for files, stdin, directories and deletes. Trigger each conflict with test adapters and verify the recommended preview parses with the original input and writes nothing.
- [x] 1.3 Correct sync ownership guidance and put dry-run examples first. Test group and push help against unlocked takeover, missing locked files and protected records in the git-sync suite.

## 2. Isolate process and transport dependencies

- [x] 2.1 Move shared errors and non-CLI primitives to defining modules; render diagnostics at the CLI boundary. Verify stable codes, hints, exit statuses and redaction with errors, entry and token-scrub tests.
- [x] 2.2 Narrow context selection and transport inputs without changing authentication or cleanup. Verify context precedence, keychain bypass, connection failures and SSH routing with existing suites.
- [x] 2.3 Separate streaming sinks and cancellation from terminal output in watch and logs. Verify interruption, early pipe closure, timeout and partial-output failure paths with stream and entry tests.
- [x] 2.4 Separate trace transformation and service execution from output formatting; verify trace summary/detail and call preview, state and response fixtures still match.

## 3. Separate resource facts from get commands

- [x] 3.1 Preserve literal kind names and derive writable and syncable subsets. Verify with typecheck, negative type cases for read-only and non-syncable kinds, and registry name and route collision tests.
- [x] 3.2 Extract the typed get operation and bind routes outside `defineKind`. Directly test exact-ID fallback, shared filters, count and limit before enrichment, and SSH-only reads without CLI output capture.
- [x] 3.3 Move capability table formatting into CLI help. Compare generated rows, input modes, SSH notes and ordering with registry facts and run discovery and resource suites.

## 4. Extract the single-item write operation

- [x] 4.1 Separate input decoding, plan construction and result rendering. Test malformed input before connection and valid typed preview/no-op/write/delete results without a process context.
- [x] 4.2 Share validation and reference rejection primitives with sync while keeping policy ordering distinct. Verify mixed failure fixtures and dry-run issue and error reporting.
- [x] 4.3 Exercise verified commits for storage, registry, integration and component kinds. Assert read-back mismatch handling, assigned IDs, patch semantics and exact restart field names with apply suites.

## 5. Extract workspace and reconciliation operations

- [x] 5.1 Isolate workspace scanning and v1 lock persistence. Round-trip existing fixtures including registry IDs, order and hashes; reject malformed paths and locks before HA access.
- [x] 5.2 Extract serialization and pull. Test ambiguous strings, generated header refresh, untouched matching files, entity renames, targeted conflicts and bulk skips.
- [x] 5.3 Build discriminated push steps from live reads, inputs and lock entries. Directly test same-push references, deferred entities, dependency order, reverse deletes and lock-only steps.
- [x] 5.4 Render dry runs from the ordered plan. Compare operation order with actual execution on identical fake states and verify preview never changes HA, files or lock.
- [x] 5.5 Execute and checkpoint verified steps, re-planning deferred inputs. Test a missing deferred entity, assigned-ID mismatch, interrupted push and successful retry; verify completed count and v1 lock contents.
- [x] 5.6 Leave only route binding and output in the sync adapter. Run the full git-sync suite and call pull and push directly without constructing a CLI process.

## 6. Build offline help and navigation

- [x] 6.1 Wire a Stricli help integration and shared bare-group renderer. Test root, explicit and implicit group help, `-h`, hidden help, `--version`, escaped arguments and command errors without running operations.
- [x] 6.2 Introduce typed sections and examples derived from route, flag and kind facts. Verify 80-column wrapping, required arguments, defaults and meaningful negative options such as `--no-ssh`.
- [x] 6.3 Render setup and task groups before reference material. Test first-screen setup, all command effects, output exceptions, environment, redaction, exit statuses and error meanings against the root page.
- [x] 6.4 Render shared apply help and all writable kind pages from kind-owned guidance. Test both help spellings, rejection of unknown/read-only kinds, applicable input modes, prerequisites, example validity and result fields; move kind-specific prose assertions to the corresponding pages.

## 7. Edit the remaining routes by workflow

- [x] 7.1 Rewrite ctx and its six children, overview, search and related. Verify the setup sequence, install variants, context selection and ID handoffs with offline help tests.
- [x] 7.2 Rewrite get and all kind pages. Verify list versus detail fields, omitted values, filters, count/limit restrictions and editor ID versus runtime entity examples against resource fixtures.
- [x] 7.3 Rewrite call, template, check, restart and upgrade. Test preview ordering, response and text modes, follow-on commands, restart warning and release prerequisites.
- [x] 7.4 Rewrite history, logbook, traces, watch and logs. Test time windows, bounded stream examples, run identifiers, termination and output exceptions.
- [x] 7.5 Consolidate sync group and leaf reference text. Verify conflict resolution, context pinning, sensitive exports, whole-record semantics, ownership, order and partial recovery remain discoverable; update README quick-start links and check them against actual routes.
- [x] 7.6 Enumerate every route and contextual page in tests. Check offline success with fail-on-access dependencies, purpose/usage/example within 24 lines at 80 columns for commands, and example parsing with inert fixtures rather than live shell execution.

## 8. Integration verification

- [x] 8.1 Run `npm run check` and compare built and source CLI output for setup, contextual help, invalid usage and a piped read. Confirm no unexpected changes to flags, operational JSON or exit status.
- [x] 8.2 On a disposable HA instance verify a read, apply preview and verified edit, pull, push preview, push and repeat no-op. Compare the lock to v1 fixtures and confirm previews leave state untouched.
- [x] 8.3 On a separate read-only HA context verify overview, discovery and an ID-based read against the documented outputs. Record unavailable checks as blocked, not passed.
