# Proposal

## Why

A trace's last step rarely explains the decision that led there. Likewise, a registered statistic says nothing about whether yesterday's readings arrived. Both investigations need compact recorded evidence with explicit gaps.

## What Changes

- **BREAKING** Expand `traces ... --summary` beyond final and errored steps. Report recorded triggers, condition comparisons, selected branches and executed actions, preserving uncertainty and omitting variable dumps. Keep detailed runs and lists unchanged.
- Add `history <id>... --period hour --summary` for per-series window coverage, first and last samples, latest values, units and missing hourly ranges. Keep metadata discovery and ordinary history separate.
- Accept `today` and `yesterday` in shared history and logbook bounds using Home Assistant's timezone. Preserve existing ISO and duration semantics.
- Explain unavailable evidence, incomplete periods and safe interpretation in command help. No natural-language causal inference.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `activity`: single-run summaries, calendar windows and hourly Recorder coverage.

## Impact

Extends existing read-only commands, time parsing, trace normalization and Recorder queries. Consumers assuming one final summary step must use recorded paths and outcomes instead. No new service, stored state, lifetime scan, metadata command variant or deployment dependency.
