# Design

## Context

- `hactl get` commands use `readHa` (`src/commands/get/read.ts`) to issue parallel WebSocket calls over one `HaSession`, validate them with ArkType schemas in `src/resources.ts`, and print redacted JSON via `printItems`.
- `getConfig` in `src/ha.ts` reads `/api/config` over HTTP for `version` and `state`.
- Large HA instances commonly have 500–3,000 entities; dumping `hactl get entities` consumes tens of thousands of tokens before an agent even knows what exists.

## Goals / Non-Goals

**Goals:** single-call instance orientation (`overview`), low-token cross-resource lookup (`search`), dependency graph lookup (`related`), and bounded `get` lists (`--state`, `--search`, `--limit`, `--count`), all strictly read-only and redacted.

**Non-Goals:** custom query DSLs (simple flags + `search` keep `--help` discoverable without inventing a query syntax), TOON or non-JSON output formats, mutating any resource.

## Decisions

**Parallel fetch over one `HaSession` for `overview`.** `overview` runs `get_config`, `get_states`, `config/device_registry/list`, `config/area_registry/list`, `config/floor_registry/list`, `config/label_registry/list`, `get_services`, `config_entries/get`, and `repairs/list_issues` concurrently on one WebSocket session. If `config_entries/get` or `repairs/list_issues` is refused or unsupported (`unknown_command`), omit that section and record its name in `unavailable` (omitted when empty) so callers can distinguish missing permissions from a healthy instance.

**Deterministic client-side token scoring for `search`.** Rather than depending on HA's `search/related` or a REST `/api/search` endpoint that varies by version, `search` fetches only the registries needed for the requested `--type` set over one WebSocket session and scores matches deterministically: exact id match > id prefix > exact name match > all-token match across id/name/area/description. Output defaults to `--limit 20` so an agent never accidentally floods its context window.

**Direct wrapper around HA's `search/related` for `related`.** HA already computes exact cross-references (including automations, scripts, scenes, config entries, devices, areas, floors, labels) server-side via `search/related`. `hactl related <kind> <id>` validates `id` exists (or checks empty/unknown response) and normalizes the returned map with sorted id arrays and omitted empty keys.

**Shared `--limit` / `--count` helper in `src/commands/get/read.ts`.** Reuse the existing `listFlags` and `checkListFlags` helpers and pass the flags to `printItems` (as `get integrations` and `get repairs` do) across the remaining six `get` commands so positive integer `--limit`, `--limit`/`--count` mutual exclusion, rejection with positional `<id>`, and `{ count }` formatting stay identical everywhere.

**Shared health and related-resource helpers.** Reuse the existing `configEntries`, `repairIssues`, `relatedResult`, `isUnhealthyEntry`, `toRepairs`, and `toRelated` helpers in `src/resources.ts` (already shipped with `hactl diagnose`), so `overview`, `related`, and `diagnose` classify health and relations identically. If `config_entries/get` or `repairs/list_issues` is refused or unsupported (`unknown_command`), `overview` omits that section and records its name (`"integrations"` or `"repairs"`) in `unavailable`, matching `diagnose`.

**Clean separation between `ctx verify` and `overview`.** With `hactl overview` owning instance metadata (`version`, `state`, counts, health), `hactl ctx verify` focuses strictly on transport readiness: HTTP (including install type via `/api/config`), WebSocket auth (`openHa`), and SSH (when configured), fail-fast in that order with existing error codes. On success it prints `{ "http": true, "websocket": true }` (plus `"ssh": true` when configured, with no redundant `ok` wrapper).

## Risks / Trade-offs

- [`overview` issues 9 WebSocket commands in parallel] → All are lightweight in-memory HA reads over one persistent socket; latency is bounded by the slowest single call (~50–200 ms).
- [Client-side `search` fetches registries before filtering] → Still one fast WebSocket round-trip and keeps the CLI stdout small (default 20 matches), which is what protects the AI agent's token budget.
