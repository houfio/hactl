# Design

## Context

- `hactl` already produces deterministic, id-sorted, null-free, redacted JSON for `entities`, `devices`, `areas`, `floors` and `labels` in `src/resources.ts`, and writes JSON atomically in `src/json-file.ts`.
- `lastChanged` timestamps fluctuate whenever HA restarts or touches an entity; including them in diffs would create noise.

## Goals / Non-Goals

**Goals:** fast, redacted point-in-time baselines and noise-free structural diffs so AI agents can verify multi-step workflows deterministically without touching HA state.

**Non-Goals:** restoring a snapshot back into HA (physical devices and registries cannot be arbitrarily rolled back via states), comparing two offline snapshot files (can be added later if needed).

## Decisions

**Omit `attributes` and `lastChanged` from snapshots by default.** Entity summaries (`id`, `name`, `state`, `area`, `areaFrom`, `device`, `integration`, `disabled`) stay compact and deterministic. Users who want attribute-level diffing opt in with `--attributes`, which records `attributes: true` in `scope` so `hactl diff` automatically compares attributes too.

**Record `scope` inside the snapshot file.** `hactl diff` reads `scope` (`domain`, `area`, `floor`, `label`, `all`, `attributes`) directly from the snapshot so callers never have to repeat filter flags and cannot accidentally diff an area snapshot against the whole home.

**Redact before writing `--out`.** Apply the shared redaction rules before serializing. They mask the active token and recognizable secret fields or shapes, but cannot detect arbitrary secrets under unrecognized names or in otherwise ordinary text. Review artifacts before sharing.

**Exit code 2 for `--exit-code` drift.** Keep exit code 1 for runtime errors, 251 for unknown commands and 252 for bad flags or arguments, distinguishing drift from failures.

## Risks / Trade-offs

- [Noisy sensor entities (e.g., power meters updating every second) show up in whole-home diffs] → Scoping with `--area`, `--domain`, `--floor` or `--label` lets agents narrow the baseline to the affected slice of the home.
