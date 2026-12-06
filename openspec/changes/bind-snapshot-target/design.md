# Design

## Context

`src/snapshot.ts` records scope but not target. `src/commands/diff.ts` reads a saved file before capturing the current active context, allowing a purely accidental cross-instance diff.

## Goals / Non-Goals

Fail closed for ordinary same-target diff, keep deliberate cross-instance diff, and avoid including target URLs or credentials in portable capture files. This is provenance, not deployment authorization.

## Decisions

Use a version-2 schema with a dedicated opaque SHA-256 provenance field over a deterministic tuple of context name and normalized URL. Capture and check against the same resolved context the command actually uses. After local parsing/selection but before contacting HA, require equality unless `--cross-instance` is present. Do not treat provenance as a compared runtime field and reject v1 snapshots without migration.

## Risks / Trade-offs

Aliased profiles require explicit cross-instance opt-in. URL equality cannot detect replacement of an instance at that URL, and its hash is not an anonymity guarantee.
