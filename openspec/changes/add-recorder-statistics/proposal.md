# Proposal

## Why

Raw state history is routinely purged and cannot address external statistics. Users need to discover the IDs used by Energy and query measurements or consumption over longer periods without direct API calls.

## What Changes

- Add read-only `get statistic [id]` with collection filters `--source`, `--unit` and `--search`. Link Energy help to statistic discovery.
- Include statistics in ranked searches only with explicit `--kind statistic`. Ordinary search keeps its current coverage and does not depend on Recorder.
- Extend `history <id>...` with `--period` for HA's five-minute and hourly through yearly buckets and repeatable `--metric` for server-side selection. Preserve raw history without a period.
- Report units, actual bucket boundaries and numeric metrics. Distinguish an unknown ID, a known series without samples and an unavailable recorder.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `resources`: Statistic metadata, collection filters and Energy navigation.
- `discovery`: Opt-in ranked statistic search.
- `activity`: Period queries, metric selection and statistical output.
- `connections`: Statistics request deadlines and unavailable Recorder diagnostics.

## Impact

Use the existing kind registry, recorder window parser and WebSocket transport. Read HA recorder metadata and statistics only. No new dependencies, top-level commands, SSH, writes, sync or lock changes. No local aggregation, unit conversion, charting, recorder maintenance or Energy reference validation.
