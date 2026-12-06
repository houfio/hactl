# Tasks

## 1. Shared diff and target resolution

- [x] 1.1 Extract the changed-attributes diff helper from `src/commands/call.ts` into a shared module so `call` and `watch` produce identical attribute diffs

## 2. `hactl watch`

- [x] 2.1 Implement `src/commands/watch.ts` with `state_changed` NDJSON streaming, `--event`, target filters (`--entity`, `--device`, `--domain`, `--area`, `--floor`, `--label`), `--count`, `--timeout` (shared `s|m|h|d` duration grammar), `--until` (with subscribe-then-check-current-state ordering), `keepAlive`, `EPIPE` and `SIGINT`/`SIGTERM` handling, and redaction; register in `src/app.ts`
- [x] 2.2 Add unit tests in `tests/watch.test.ts` covering state diffs, target filters, `--event`, `--count`, `--timeout`, `--until` (already satisfied, reached in time, timed out, and matching redacted rather than raw state both initially and for events), both orders when count and state bounds are combined, connection drop, closed pipe, and secret-state redaction

## 3. Help and verification

- [x] 3.1 Update root `--help` with the read-only listing, NDJSON and partial stdout on failure. Verify root help and `watch --help`, including redacted state matching, state-vs-time and first-bound semantics, in `tests/help.test.ts`
- [x] 3.2 Run `npm run check` and verify all tests pass

## Workflow follow-up

- Archive the change after review.
