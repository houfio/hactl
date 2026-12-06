# Proposal

## Why

Home Assistant is event-driven, yet AI agents today can only poll `hactl get entities` in a loop or tail unbounded `hactl logs --follow`. MCP servers cannot natively stream or block on live device events, and unbounded streams hang agent shell tools. A bounded, filterable NDJSON event stream (`hactl watch`) lets agents observe real-time state changes, verify asynchronous automations, and wait deterministically for a target state.

## What Changes

- New `hactl watch`: streams `state_changed` events (default) or any HA event type (`--event <type>`) as NDJSON, redacted line-by-line, without SSH.
- Target filters for `state_changed`: repeatable `--entity`, `--device`, `--domain`, `--area`, `--floor`, `--label`, validated up front (`not_found` for unknown ids).
- Agent-safe bounds: `--timeout <duration>`, `--count <n>`, and `--until <state>` (matching the printed, redacted state both initially and for events). With both count and state bounds, whichever is reached first ends the stream successfully. If the timeout fires while the stream is still running and the requested state is unmet, fail with `timeout`.
- Compact diff output for `state_changed`: `{ time, id, from, state, attributes, context, parentContext }`, with `attributes` containing only changed keys (removed as `null`, omitted when none changed).
- Root `--help` lists `watch` among the read-only commands and documents NDJSON and the partial-stdout exception on failure.

## Capabilities

### New Capabilities
- `watch`: live NDJSON state and event streaming with target filters and agent-safe termination bounds (`hactl watch`).

### Modified Capabilities
- `queries`: list `watch` among the read-only commands in root `--help`.
- `redaction`: cover `watch` NDJSON event lines under the shared redaction guarantee.

## Impact

- New command: `src/commands/watch.ts`, registered in `src/app.ts`.
- Reuses `HaSession.subscribe`, `keepAlive`, `lost` in `src/ws.ts`, target resolution from `src/commands/service.ts` / `src/resources.ts`, and the shared duration grammar (positive whole number with `s|m|h|d`, matching `logbook`/`history`).
- Root `--help`, `watch --help` (cross-referencing `hactl logbook --context` / `hactl traces --context` only once `add-history-and-traces` lands), and unit tests in `tests/watch.test.ts`.
- No new dependencies.
