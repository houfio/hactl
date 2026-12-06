# Proposal

## Why

A logbook time window can return a large successful response; a request timeout does not bound what an agent must consume.

## What Changes

- Add an opt-in `--limit` that keeps the newest matching entries in the existing oldest-first output order.
- Leave the default array and query window unchanged. Raw log tails already offer `--lines`; indefinite follow is a separate workflow.

## Capabilities

### Modified Capabilities

- `logbook`: Deterministic output bounds for investigation scripts.

## Impact

Changes `src/commands/logbook.ts` and its tests. This bounds CLI output, not the HA response size.
