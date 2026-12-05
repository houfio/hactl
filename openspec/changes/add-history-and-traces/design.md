# Design

## Context

- `hactl` already communicates over Home Assistant's WebSocket API (`src/ws.ts`) and redacts structured data (`redactData`) and entity states (`redactState`) in `src/redact.ts`.
- HA exposes recorder history via `history/history_during_period`, logbook via `logbook/get_events`, and automation/script execution traces via `trace/list`, `trace/get` and `trace/contexts` — all over WebSocket without requiring SSH.

## Goals / Non-Goals

**Goals:** token-compact history/logbook/trace reads with sensible defaults (changes-only, no attribute dumps unless asked, bounded `--limit`), plus one-command `context_id` causal correlation.

**Non-Goals:** long-term recorder statistics aggregation (`recorder/statistics_during_period` can be a separate follow-up), editing automations, live tailing (covered by `add-watch`).

## Decisions

**Shared duration parser in `src/time.ts`.** Accepts compact relative durations (`30s`, `15m`, `2h`, `7d`) and ISO 8601 timestamps, resolving against injected `now()` for deterministic unit tests.

**Changes-only and attributes-off defaults for `history`.** `history/history_during_period` supports `minimal_response: true`, `significant_changes_only: true`, and `no_attributes: true`. Using these by default cuts payload size by 80–95% on noisy sensors while still letting agents opt into `--attributes` or `--all-samples` when needed. Secret entity states are redacted using the entity's current state/attributes (`redactState`) fetched alongside the history query.

**Entity-id to trace `item_id` resolution.** HA's `trace/get` takes `{ domain, item_id, run_id }`, where `item_id` for an automation is its `attributes.id` (unique config id) and for a script is the object id after `script.`. `hactl traces` resolves `<entity-id>` to `{ domain, item_id }` automatically via `get_states` so agents never have to look up internal `item_id`s manually.

**`--context` combines `trace/contexts` and `logbook/get_events`.** Given `context_id`, `hactl traces --context <id>` calls `trace/contexts` (to map the context id to matching `{ domain, item_id, run_id }` entries), fetches each run's summary via `trace/get`, and queries `logbook/get_events` filtered to matching `context_id` / `context_parent_id`.

## Risks / Trade-offs

- [HA stores only `stored_traces` recent runs per automation (default 5)] → Documented in `hactl traces --help` so agents understand why older runs return `not_found`.
- [`history/history_during_period` requires the `recorder` integration] → If HA returns `unknown_command`, surface `ha_error` with a clear message that `recorder` is not enabled.
