# Tasks

## 1. Shared groundwork

- [ ] 1.1 In `src/ws.ts`, make a missing reply to `trace/list`, `trace/get` and `logbook/get_events` fail with `timeout`, alongside `call_service` and `render_template`. Only the call keeps its "may still be running" hint. Verify in `tests/ws.test.ts` that each command times out as `timeout` and that another command still times out as `unreachable`
- [ ] 1.2 Add `unique_id` to the entity registry schema in `src/resources.ts` and `unique_id` values to `tests/fixtures/ha/entity_registry.json` for an automation and a script. Add an automation without a registry entry to `states.json`. Verify that the existing `get` tests still pass
- [ ] 1.3 Add `now()` to `HactlContext` and the test helpers. Add a time-window parser for durations, dates and date-times, with local time for values without an offset. Verify in a new `tests/window.test.ts` with a fixed `TZ`: each form, local midnight for a bare date, `Z` and an offset, February 31 and other unreadable values, a start in the future, and a start not before the end
- [ ] 1.4 Widen the `timeout` and `not_found` meanings in `src/errors.ts`. Verify that `tests/help.test.ts` still matches the error list

## 2. Redaction

- [ ] 2.1 Add to `src/redact.ts` the hiding of the state of state objects (`entity_id`, `state`, `attributes`) anywhere in a value, and of a `code` key in a step's `result.params.service_data`. Verify in `tests/redact.test.ts` the "Secret states in traces and the logbook" and "Service-call codes in traces" scenarios, nested state objects, and that `redactData` alone does not change
- [ ] 2.2 Verify in `tests/redact.test.ts` that `redactText` covers a trace error and a logbook message as the "Trace error" and "Logbook message" scenarios describe, combined with `hideSecrets`

## 3. `hactl traces`

- [ ] 3.1 Add `src/commands/traces.ts` with fixtures for `trace/list` and `trace/get`, covering the list form: resolution through the registry's `unique_id`, sorting by `start`, field renaming and `notTriggered`. Verify the "List the runs" scenarios in a new `tests/traces.test.ts`, including `[]` for no runs
- [ ] 3.2 Add the single-run form and `last`: flatten and sort steps, drop `this`, map `child_id` back to an entity id with the `<domain>.<item_id>` fallback, and print `context`. Verify the "Read one run" and "Steps" scenarios, including steps with equal timestamps and a child whose script has no registry entry
- [ ] 3.3 Add the failures: `usage_error` for another domain or a malformed id with no connection opened, `not_found` for an unknown entity, an automation without an id (with the hint) and an unknown run or `last` without runs, and `ha_error` for a non-admin token. Verify every "Which automations and scripts have traces" and "Traces need an admin token" scenario, with standard output empty in each
- [ ] 3.4 Apply trace redaction in the order the design gives, reading `get_states` first. Verify the trace scenarios of `redaction`, and that no `trace/*` command is sent when `get_states` fails
- [ ] 3.5 Write `hactl traces --help` and register the command in `src/app.ts`. Verify the "Traces help" scenario in `tests/help.test.ts`

## 4. `hactl logbook`

- [ ] 4.1 Add `src/commands/logbook.ts` with a `logbook/get_events` fixture: the window flags, sent as UTC, defaulting to the last hour from `now()`; entry mapping to `time`, `entity`, `context`, `run` and `cause`; sorting by `time`. Verify the "Read the logbook", "Logbook entries" and "Time window" scenarios in a new `tests/logbook.test.ts`, including that a bad window opens no connection
- [ ] 4.2 Add `--entity`, `--device` and `--context`, checked with `checkTargets` before the query. Verify every "Filters" scenario, including that `logbook/get_events` is not sent for an unknown id, and that `[]` from HA is printed as `[]`
- [ ] 4.3 Add logbook redaction: current-attribute `redactState` for entry and cause states, `hideSecrets`, `redactText` for messages and `redactData` with the token. Verify the logbook scenarios of `redaction`, including an earlier password value that differs from the current one
- [ ] 4.4 Add the `timeout` hint about narrowing the window or filter. Verify the "Slow logbook" scenario of `logbook` and of `connections`
- [ ] 4.5 Write `hactl logbook --help` and register the command. Verify the "Logbook help" scenario in `tests/help.test.ts`

## 5. Top-level help and README

- [ ] 5.1 Name `traces` and `logbook` in the root help, among the commands that only read and in the command overview, and add an example of each to the README. Verify the updated read-only scenario in `tests/help.test.ts`, and that the README examples match the commands' `--help`

## 6. Integration

- [ ] 6.1 Verify that `npm run check` passes
- [ ] 6.2 Against a local container instance, with an automation calling a script and an `input_text` in password mode:
  - list its runs and read `last`
  - follow `child` to the script's run
  - use the run's `context` with `hactl logbook --context`
  - read the logbook for an entity, a device and a date window
  - confirm `this` appears in HA's raw changed variables and not in the output
  - confirm the password helper's value appears in neither command's output
- [ ] 6.3 Verify that a non-admin token gets `ha_error` from `hactl traces` and can read `hactl logbook`
- [ ] 6.4 Run the `--help` examples of both commands against that instance and verify that each succeeds

## Workflow follow-up

- Archive the change after review.
