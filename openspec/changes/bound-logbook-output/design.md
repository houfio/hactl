# Design

## Context

`src/commands/logbook.ts` already returns chronological JSON and supports filters. `src/commands/history.ts` has a limit precedent for a recorded-data command.

## Goals / Non-Goals

Bound the JSON rows sent to the caller without changing default behavior. Do not promise a bound on HA work or add pagination or log-follow behavior.

## Decisions

Parse a positive integer through shared limit validation before contacting HA. Once existing filters and chronological ordering have been applied, retain the newest N items while preserving their relative order. Leave timeouts and data redaction unchanged.

## Risks / Trade-offs

The full upstream response may still be large; agents should narrow the window and filters as well.
