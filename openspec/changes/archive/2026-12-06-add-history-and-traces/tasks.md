# Tasks

## 1. Shared groundwork

- [x] 1.1 In `src/ws.ts`, make missing replies to `trace/list`, `trace/get`, `trace/contexts`, `logbook/get_events` and `history/history_during_period` fail with `timeout` alongside `call_service` and `render_template` (only `call_service` keeps the "may still be running" hint); verify in `tests/ws.test.ts`
- [x] 1.2 Add `unique_id` to the entity registry schema in `src/resources.ts` and add fixtures for an automation, a script, and an automation without a registry entry; verify existing `get` tests pass
- [x] 1.3 Add `now()` to `HactlContext` and test helpers; add shared time-window parser (`--since`/`--until` for durations, local dates, and ISO date-times); test invalid values, future starts, reversed windows, and a past start with a future end in `tests/window.test.ts`
- [x] 1.4 Widen `timeout` and `not_found` meanings in `src/errors.ts`; verify `tests/help.test.ts`

## 2. Redaction

- [x] 2.1 In `src/redact.ts`, add state-object hiding (`{ entity_id, state, attributes }`) and `code` hiding in trace `result.params.service_data` without changing `redactData` alone; verify in `tests/redact.test.ts`
- [x] 2.2 Verify `redactText` + `hideSecrets` + current-attribute `redactState` for trace errors, logbook messages/states, and history states in `tests/redact.test.ts`

## 3. `hactl traces`

- [x] 3.1 Implement `src/commands/traces.ts` for run listing (`unique_id` resolution, oldest-first sort, `notTriggered`), single run + `last` (flattened sorted `steps`, drop `this`/`config`/`blueprint_inputs`, `child` mapping, `context`), `--summary`, and `--context <id>` (`trace/contexts` reverse lookup)
- [x] 3.2 Add failures (`usage_error` for non-automation/script id, `not_found` for unknown entity, missing `id` with hint, unknown run/context or `last` with no runs, `ha_error` for non-admin) and ordered trace redaction (aborting if `get_states` fails)
- [x] 3.3 Register in `src/app.ts` and add comprehensive tests in `tests/traces.test.ts`

## 4. `hactl logbook`

- [x] 4.1 Implement `src/commands/logbook.ts` using the shared time-window parser, `checkTargets` for `--entity`/`--device`, `--context`, entry/cause mapping, oldest-first sort, full logbook redaction, and `timeout` narrow-window hint
- [x] 4.2 Register in `src/app.ts` and add tests in `tests/logbook.test.ts`

## 5. `hactl history`

- [x] 5.1 Implement `src/commands/history.ts` using `history/history_during_period`, the shared time-window parser, `checkTargets`, compact defaults (`significant_changes_only`, `minimal_response`, `no_attributes`), `--all-changes`, `--attributes`, `--limit`, full history redaction, and `timeout` narrow-window hint
- [x] 5.2 Register in `src/app.ts` and add tests in `tests/history.test.ts`

## 6. Help, README and verification

- [x] 6.1 Write `--help` for `traces`, `logbook`, and `history`, distinguishing the HA event `--context` from a hactl profile. Extend the root help read-only list without dropping discovery. Add `hactl traces` alongside `hactl related` in `diagnose --help`, and update README; verify in `tests/help.test.ts` and the README test
- [x] 6.2 Run `npm run check` and verify all tests pass
- [x] 6.3 Against a local container instance, verify `traces` (list, `last`, `child`, `--summary`, `--context`), `logbook` (`--context`, `--entity`, `--device`, window), `history` (sensor series, defaults vs `--attributes`), password-helper redaction across all three, and non-admin behavior

## Workflow follow-up

- Archive the change after review.
