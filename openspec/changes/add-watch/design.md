# Design

## Context

- `src/ws.ts` already implements `subscribe(eventType, listener)`, `keepAlive()`, `lost()`, and `close()`.
- `src/commands/call.ts` already computes changed-attribute diffs and resolves entity/area/floor/label targets.
- `src/commands/logs.ts` handles `--follow` pipe-close (`EPIPE`); `watch` should handle `EPIPE` and `SIGINT`/`SIGTERM` cleanly.

## Goals / Non-Goals

**Goals:** real-time NDJSON event streaming with agent-safe stopping bounds (`--timeout`, `--count`, `--until`), full redaction, and zero reconnect ambiguity.

**Non-Goals:** firing events (`call` already covers actions; firing arbitrary events is a mutation and out of scope here), server-side Jinja trigger subscriptions, auto-reconnecting.

## Decisions

**NDJSON (one JSON object per line) instead of a JSON array.** A streaming command cannot wait until exit to close a JSON array; NDJSON lets callers pipe to `jq` or read line-by-line immediately while remaining valid JSON per line.

**Stop on the first satisfied bound.** With both `--count` and `--until`, reaching the event count or the target state first ends the stream successfully, including when the current-state check finds the target already satisfied.

**Match the state as printed.** Apply the same state redaction for the initial check and streamed events before comparing with `--until`, as `get entities --state` does.

**Check current state before blocking on `--until`.** Agents frequently run `hactl call ... --wait 0` followed by `hactl watch --entity X --until Y --timeout 30s`. If `X` already transitioned between the two commands, waiting only for future `state_changed` events would hang until timeout. Checking `get_states` after subscribing (to avoid a race window) guarantees `--until` never misses an already-reached state.

**Share attribute-diff and redaction logic with `call`.** Factoring the attribute-diff helper out of `src/commands/call.ts` keeps `call` and `watch` output identical in shape and avoids duplicating `redactState`/`redactData` calls.

## Risks / Trade-offs

- [Race between `get_states` and `subscribe_events` for `--until`] → Subscribe first, buffer incoming events during `get_states`, check current state, then drain buffered events.
- [High-volume instances when running `hactl watch` without filters] → Documented in `--help`; agents are guided to pass filters and `--timeout`/`--count`.
