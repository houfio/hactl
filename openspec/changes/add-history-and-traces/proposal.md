# Proposal

## Why

When debugging automations or answering "what happened and why?", AI agents today can only see current entity states and Core logs. Without state history, logbook entries, automation/script execution traces and `context_id` causal correlation, an agent cannot see past state transitions, inspect why an automation branch failed, or trace which trigger caused a device to change.

## What Changes

- New `hactl history <entity-id>`: reads recorded state history over a time window (`--since`, `--until`, `--limit`, `--attributes`, `--all-samples`), defaulting to state-change transitions without attribute dumps to keep output token-efficient.
- New `hactl logbook`: reads HA's logbook timeline (`--entity` repeatable, `--since`, `--until`, `--limit`), returning compact redacted events including `contextId` and `parentId`.
- New `hactl traces [entity-id] [run-id]`: lists recent automation/script execution traces (`--domain`, `--limit`) or inspects one run's trigger, conditions, step path, errors and variables (`--summary` for compact step-only view).
- New causal correlation on `hactl traces --context <context-id>`: resolves a `context_id` from `logbook` or `history` into its triggering trace(s) and related logbook events in one call.
- All three commands are strictly read-only, require no SSH, and redact every value from the instance.

## Capabilities

### New Capabilities
- `history`: recorded state history, logbook timelines, automation/script traces, and `context_id` causal-chain correlation (`history`, `logbook`, `traces`).

### Modified Capabilities
- `queries`: list `history`, `logbook` and `traces` among the read-only commands in root `--help`.
- `redaction`: cover `history`, `logbook` and `traces` outputs (including trace variables and error messages) under the shared redaction guarantee.

## Impact

- New commands: `src/commands/history.ts`, `src/commands/logbook.ts`, `src/commands/traces.ts`, plus shared duration/timestamp parser (`src/time.ts`), wired in `src/app.ts`.
- New WebSocket calls: `history/history_during_period`, `logbook/get_events`, `trace/list`, `trace/get`, `trace/contexts` (all read-only over `HaSession`).
- Root `--help` and new command `--help` texts; unit tests in `tests/`.
- No new dependencies.
