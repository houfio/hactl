# Tasks

## 1. Query

- [x] 1.1 Move the target and data flags, target checks and error explanations `call` and `query` share into one place; verify `tests/call.test.ts` still passes
- [x] 1.2 Add `hactl query` with the response-only check; verify every `queries` scenario except the top-level help, and that no `call_service` is sent for a refused service
- [x] 1.3 Write its `--help`, say in the app help which commands only read, and add it to the README; verify both help scenarios and the README test

## 2. Call

- [x] 2.1 Refuse response-only services in `call`; verify the "Services that require a response", "Response data" and "Waiting for changes" scenarios
- [x] 2.2 Update the `--help` of `call` (including its forecast example) and `get services`, and the `timeout` and `not_found` meanings if their wording no longer fits; verify the help tests

## 3. Integration

- [x] 3.1 Verify `npm run check` passes
- [x] 3.2 Against a local container instance, query a forecast, calendar events and statistics, confirm `query` refuses a light and a script, and `call` refuses a forecast

## Workflow follow-up

- Archive the change after review.
