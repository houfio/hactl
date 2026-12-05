# Proposal

## Why

`hactl` can read the current state and act, but it cannot show what happened earlier. Questions like "why did this automation run, or not, and what did it do?" and "what changed this light, and when?" have answers in Home Assistant's automation traces and logbook. `hactl` cannot read either, so debugging an automation needs the web UI.

## What Changes

- New `hactl traces <automation.x|script.y>`: lists the stored runs of one automation or script, oldest first, each with its trigger, how it ended and its error.
- New `hactl traces <id> <run>`: prints one run as a list of steps in time order, each with its path, result, error, template errors and changed variables. A step that started a script names that script's run, so it can be followed with the same command. `last` stands for the newest run.
- New `hactl logbook`: prints logbook entries for a time window, oldest first, with what caused each one. It can be filtered to entities, devices or a context id. A trace prints its context id, so `hactl logbook --context <id>` shows what that run caused.
- `--since` and `--until` take a duration ago (`30m`, `2h`, `7d`) or a date and time. The window defaults to the last hour.
- Both commands only read, so they can be allowed for an agent without allowing `call`. Traces need an admin token, as Home Assistant requires. The logbook does not.
- Redaction covers both. Traces get the same secret-value replacement as rendered templates, because their variables are rendered values. A `code` in the data of a recorded service call is hidden.
- A trace or logbook request that Home Assistant does not answer within 10 seconds fails with `timeout` instead of `unreachable`, as a slow database query is not a lost connection.

## Capabilities

### New Capabilities
- `traces`: listing and reading the stored runs of an automation or script.
- `logbook`: reading the logbook of an instance for a time window.

### Modified Capabilities
- `queries`: the top-level help names `traces` and `logbook` among the commands that only read.
- `redaction`: covers traces and logbook entries; secret values are replaced in traces as in rendered templates; service-call codes in traces are hidden.
- `connections`: a trace or logbook request without a reply is a `timeout`.

## Impact

- New `src/commands/traces.ts`, `src/commands/logbook.ts` and a shared time-window parser. Also `src/app.ts`, `src/errors.ts` (wider `timeout` and `not_found` meanings), `src/ws.ts` (which commands time out as `timeout`), `src/redact.ts`, `src/resources.ts` (entity registry `unique_id`), README.
- Home Assistant: the `trace/list`, `trace/get`, `logbook/get_events`, `get_states` and `config/entity_registry/list` WebSocket commands.
- No new dependencies and no new error codes.
- Overlaps the in-progress `add-env-token` change only in `src/ws.ts`. The two change different requirements of `connections`.
- The in-progress `add-check` change rewrites the same `queries` requirement to add `check` to the read-only list. Whichever is archived second includes all three commands.
