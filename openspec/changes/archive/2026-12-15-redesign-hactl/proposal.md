# Proposal

## Why

People and agents need to find the right command, understand its effects and see a valid example without reading a reference manual first. Today the first `apply` example is on line 103, and the same resource rules are expressed in command prose, kind definitions and execution paths that can disagree.

## What Changes

- Organize root help by task and effect, put examples before reference material, and make command, group and resource help work offline.
- Give `apply <kind> --help` its own page with accepted input, ID source, write semantics, prerequisites, preview and result. Keep shared rules and the capability overview on `apply --help`.
- Correct misleading guidance on sync ownership and hash conflicts. Put previews before writes and explain when a command has no preview.
- Separate CLI rendering from typed operations. Keep kinds responsible for resource facts, move command construction out of the kind model and derive help from the same capabilities used at runtime.
- Split workspace handling, reconciliation and execution. Share single-item planning and verification without conflating sync's full-record semantics with direct edits.

## Capabilities

### New Capabilities

None. The existing CLI contract owns discoverability.

### Modified Capabilities

- `cli`: Define layered help, contextual write documentation and usable recovery hints while retaining existing output, failure and effect guarantees.

## Impact

Changes affect the CLI entry point, command and kind definitions, apply and sync internals, shared runtime dependencies, help tests and README examples. Help text, layout and hint wording change. No operational command, flag, result field, exit status, context format or version 1 lock format changes are intended. Keep Stricli for parsing; no new runtime dependency is planned.

New product features (including status, forget, completion and machine-readable schemas), changes to write concurrency and a public SDK are separate decisions. The refactor must pay for itself through testable operations and less duplicated behaviour, not by requiring those features.
