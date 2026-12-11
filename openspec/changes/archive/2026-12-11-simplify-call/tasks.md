# Tasks

## 1. Live calls

- [x] 1.1 Send live calls to `POST /api/services/<domain>/<service>` (with `?return_response` for response data), print `{ id, state, attributes }` from HA's changed states sorted by `id`, and map an unanswered call to `timeout`; verify with `tests/call.test.ts` cases for changed states, `[]`, response data and the restart hint
- [x] 1.2 Remove `--wait`, the `state_changed` subscription and live-call target matching; verify `hactl call x.y --wait 1` fails with `usage_error` and `npm run typecheck` passes

## 2. Dry run, help and docs

- [x] 2.1 Keep target expansion for `--dry-run` only and verify the area, `all` and group-member dry-run tests pass
- [x] 2.2 Update `call --help` (output source, no late changes, `watch --until` example) and README; verify `npm run check` passes
- [x] 2.3 Verify against the dev instance (`npm run dev:up`): toggle a demo light, call `weather.get_forecasts`, and preview an area call with `--dry-run`

## Workflow follow-up

- Commit the implementation, then archive the change and commit the archive separately.
