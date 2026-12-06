# Design

## Context

`src/commands/rollback.ts` checks backup context and URL, but restores without checking the current body. Its dry run already reads current state and can expose the expected hash.

## Goals / Non-Goals

Make every standalone restore intentionally target a reviewed live state. Do not migrate backups, change standalone apply hash semantics or support journal preimage restore.

## Decisions

Require one of `--if-hash <sha256>` or `--if-absent` for a mutating restore; reject both together or either with `--dry-run`. Keep preview's current hash and distinguish confirmed absence from unavailable. Reuse the editor adapter and collision check, placing the fresh guard just before write. Do not infer absence from a generic 404. Return stable conflict for expectation mismatch and retain read-back verification.

## Risks / Trade-offs

The user must review the current config before selecting its exact expectation. An intentionally approved restore can replace that reviewed value. This narrows, but does not eliminate, the HA read/write race.
