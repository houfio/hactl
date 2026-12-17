# Proposal

## Why

Hourly summaries and offline reverse lookup each require a redundant flag. Some apply commands offer an override for checks they never perform, and flat option lists hide which choices are mutually exclusive.

## What Changes

- **BREAKING** Replace `history <id> --period hour --summary` with `history <id> --summary`. Keep `--period hour` for samples.
- **BREAKING** Replace `related <kind> <id> --references --workspace` with `related <kind> <id> --workspace`. Keep `--references` for deployed lookup.
- **BREAKING** Reject `--allow-unknown-refs` for apply kinds without missing-reference checks. Remove it from their help.
- Show modes in usage and group long option lists by purpose. Separate write overrides from previews and guards.

## Capabilities

### New Capabilities

### Modified Capabilities

- `activity`: Select hourly coverage independently of statistic samples.
- `discovery`: Select native relationships, deployed references or workspace references directly.
- `apply`: Offer the reference override only where it can change validation.
- `cli`: Make mode restrictions and write overrides easy to find in built-in help.

## Impact

P3 follows `consolidate-reference-semantics` and `consolidate-inspection-reads`. Update parsing, help, examples and tests. Scripts using replaced combinations must switch to the shorter forms. No aliases, additional flags, command changes outside these modes, output schema changes, new dependencies or lock migration.
