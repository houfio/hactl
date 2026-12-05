# Tasks

## 1. Time window parsing

- [ ] 1.1 Add `src/time.ts` parsing relative durations (`s`, `m`, `h`, `d`) and ISO 8601 timestamps into UTC ISO strings, validating `since <= until`; add unit tests in `tests/time.test.ts`

## 2. `hactl history` and `hactl logbook`

- [ ] 2.1 Implement `src/commands/history.ts` using `history/history_during_period` with `--since`, `--until`, `--limit`, `--attributes`, `--all-samples`, entity validation, and `redactState` / `redactData`; register in `src/app.ts`
- [ ] 2.2 Implement `src/commands/logbook.ts` using `logbook/get_events` with repeatable `--entity`, `--since`, `--until`, `--limit`, and redaction; register in `src/app.ts`
- [ ] 2.3 Add unit tests in `tests/history.test.ts` and `tests/logbook.test.ts` including secret-state redaction and invalid window errors

## 3. `hactl traces` and context correlation

- [ ] 3.1 Implement `src/commands/traces.ts` supporting list mode (`trace/list`), run detail + `--summary` (`trace/get`), automatic `<entity-id>` to `{ domain, item_id }` resolution, and `--context <context-id>` causal-chain resolution (`trace/contexts` + `trace/get` + `logbook/get_events`); register in `src/app.ts`
- [ ] 3.2 Add unit tests in `tests/traces.test.ts` covering list, single run, `--summary`, `--context` correlation, unknown run, and trace variable redaction

## 4. Help and verification

- [ ] 4.1 Update root `--help` in `src/app.ts` and verify all new `--help` outputs in `tests/help.test.ts`
- [ ] 4.2 Run `npm run check` and verify all tests pass

## Workflow follow-up

- Archive the change after review.
