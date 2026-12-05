# Proposal

## Why

`hactl` can read current state and call services, but it cannot show what happened earlier. Questions like "why did this automation run or fail?", "what changed this light and what caused it?", and "what were this sensor's values over the last 2 hours?" live in Home Assistant's automation traces, logbook, and recorder history. Giving AI agents and users one cohesive, read-only, token-bounded, fully redacted historical toolset (`history`, `logbook`, `traces`) with bidirectional `context` linking eliminates guesswork and web UI detours.

This proposal supersedes and folds in `add-traces-and-logbook`.

## What Changes

- New `hactl traces <automation.x|script.y>`: lists stored runs oldest first with `run`, `start`, `state`, `finish`, `execution`, `trigger`, `lastStep`, `error` and `notTriggered`.
- New `hactl traces <id> <run|last>`: prints one run as timestamp-ordered `steps` (with `path`, `time`, `result`, `error`, `templateErrors`, changed `variables` without `this`, and `child` `{ id, run }` for called scripts), plus its `context` id so `hactl logbook --context <id>` shows what the run caused. Supports `--summary` for a compact outcome-and-error view.
- New `hactl traces --context <context-id>`: reverse-correlates a `context` id (from `hactl logbook` or `hactl watch`) via `trace/contexts` back to the automation or script run that caused it.
- New `hactl logbook`: prints logbook entries for a time window oldest first with `cause` details; filterable by repeatable `--entity`, repeatable `--device`, or `--context <id>`, with unknown targets rejected before querying.
- New `hactl history <entity-id>...`: reads recorder state history via `history/history_during_period` (covering continuous sensors with a unit of measurement that HA omits from the logbook), defaulting to significant changes only with attributes omitted (`--all-changes`, `--attributes`, `--limit`).
- Shared `--since` and `--until` time-window parser across `logbook` and `history`: accepts durations (`30m`, `2h`, `7d`), local dates (`YYYY-MM-DD`), or ISO 8601 date-times (default last hour).
- All three commands only read (`traces` needs an admin token; `logbook` and `history` do not). Full redaction covers all three, including `hideSecrets`, state-object redaction, current-attribute `redactState` for historical states, and hiding `code` in recorded service-call data.
- Missing replies to `trace/*`, `logbook/get_events`, and `history/history_during_period` fail with `timeout` (10s) instead of `unreachable`.

## Capabilities

### New Capabilities
- `history`: compact recorder state history (`hactl history`).
- `logbook`: causal logbook queries (`hactl logbook`).
- `traces`: automation and script trace listing, step inspection, summary view, and `--context` reverse lookup (`hactl traces`).

### Modified Capabilities
- `queries`: top-level `--help` names `history`, `logbook` and `traces` among the read-only commands.
- `diagnostics`: `hactl diagnose --help` points to `hactl traces` alongside `hactl check`.
- `redaction`: covers traces, logbook entries, and history entries; replaces known secret values (`hideSecrets`), redacts state objects and historical states, and hides service-call `code` values in traces.
- `connections`: trace, logbook, and history WebSocket requests without a reply within 10 seconds fail with `timeout`.

## Impact

- New `src/commands/traces.ts`, `src/commands/logbook.ts`, `src/commands/history.ts`, and a shared time-window parser.
- `src/app.ts`, `src/errors.ts` (wider `timeout` and `not_found` meanings), `src/ws.ts` (`timeout` command set), `src/redact.ts`, `src/resources.ts` (entity registry `unique_id`), README.
- Home Assistant WebSocket commands: `trace/list`, `trace/get`, `trace/contexts`, `logbook/get_events`, `history/history_during_period`, `get_states`, `config/entity_registry/list`.
- No new dependencies and no new error codes.
