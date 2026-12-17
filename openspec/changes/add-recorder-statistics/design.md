# Design

## Context

`readRecorder` parses the window but always validates entity/device targets. That would reject external and historical statistics. `searchKindNames` currently drives both accepted and default kinds. Registering an ordinary search hook alone would add a Recorder dependency to every search.

## Goals / Non-Goals

**Goals:** Share one metadata projection between discovery and period history. Keep HA responsible for units, calendar alignment and accumulation semantics.

**Non-Goals:** No fallback from raw history to statistics, live entity enrichment, local resampling, conversion flags, persistent cache or write support.

## Decisions

1. **Use a read-only kind.** Define `statistic` in `src/kinds/` with typed metadata reads via `recorder/get_statistics_metadata`. Omit `statistic_ids` for a collection and send the requested IDs for detail and history. A single batched metadata read validates the whole request and supplies units without reading states. Map `mean_type` 0/1/2 to none/arithmetic/circular; the legacy `has_mean` boolean loses circular means. Use `has_sum` for sum capability.
2. **Separate accepted from default search kinds.** Derive defaults from a typed opt-in marker on the kind, not a name check in the search engine. Reuse its collection text projection for ranked results. No document hook. This preserves existing ranking and avoids silently querying two inventories for the same sensor.
3. **Select the mode by period, not ID syntax.** Parse options and the shared window before connecting. Reuse the recorder session and deadline handling, keeping raw target checks on the raw path. For periods, resolve metadata and then call `recorder/statistics_during_period` once with distinct IDs, ISO bounds, period and a deduplicated `types` list. Explicitly request defaults including `change`; map `lastReset` to `last_reset`. Do not send entity filters or unit overrides.
4. **Normalize at the boundary.** HA converts to its display unit by default. Prefer `display_unit_of_measurement` over `statistics_unit_of_measurement`; retain the latter separately for inspection. Validate bucket fields, convert millisecond timestamps directly to UTC ISO strings, and project only requested, present metrics. Raw compressed history uses seconds and string states; keep its decoder separate. Preserve HA's boundaries and apply limits per series after ordering.
5. **Fail atomically.** Classify both recorder commands as timed requests in the existing WebSocket transport. Translate only the statistics API's unknown-command response into Recorder guidance. Do not suppress refused or malformed replies or retry with raw history.

## Risks / Trade-offs

- Large windows can produce large replies. `--limit` bounds output, not the HA query; document narrower windows, coarser periods and server-side metric selection.
- HA can expand calendar windows to whole local periods. Show actual UTC instants, including DST transitions, without promising complete current buckets.
- Metadata and samples are separate reads. A known ID can disappear between them; report an empty series if the successful sample response omits it, not a fabricated zero.

## Migration Plan

Ship as additive read behavior. Existing invocations, contexts and workspace files need no changes. Rolling back the CLI removes only the new read options and kind.
