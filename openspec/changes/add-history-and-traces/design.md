# Design

## Context

- `src/ws.ts` sends commands over one session. A reply not received in 10 seconds is `unreachable`, except `call_service` and `render_template`, which are `timeout`.
- `src/redact.ts` has `redactData`, `redactText`, `redactState`, and `collectSecrets`/`hideSecrets`.
- `checkTargets` in `src/commands/service.ts` fails with `not_found` for unknown entity and device ids using `get_states`, the entity registry, and the device registry.
- Home Assistant WebSocket APIs:
  - `trace/list` (`domain`, optional `item_id`), `trace/get` (`domain`, `item_id`, `run_id`), `trace/contexts` (maps `context_id` → `{ domain, item_id, run_id }`). All `trace/*` commands require an admin token. `item_id` is the entity's `unique_id` (an automation without an `id` has no registry entry and no stored traces).
  - `logbook/get_events` (`start_time`, optional `end_time`, `entity_ids`, `device_ids`, `context_id`). Does not require an admin. Excludes continuous sensors with a unit of measurement.
  - `history/history_during_period` (`start_time`, `end_time`, `entity_ids`, `minimal_response`, `significant_changes_only`, `no_attributes`). Does not require an admin. Covers continuous sensors that logbook excludes.

## Goals / Non-Goals

**Goals:** give agents and users a single coherent read-only historical workflow — `history` for state/sensor series, `logbook` for causal events, `traces` for step-by-step automation/script debugging — linked bidirectionally via `context` ids (`traces` → `logbook --context`, and `logbook`/`watch` → `traces --context`), sharing one time-window parser and thorough redaction.

**Non-Goals:**
- Live following (`hactl watch` in `add-watch` covers live streaming).
- Long-term statistics (`recorder/statistics_during_period`), `logbook/get_action_calls`, or `trace/debug/*` breakpoints (which mutate running scripts).
- Printing raw automation `config` or `blueprint_inputs` inside a trace.

## Decisions

**Entity ids in, `unique_id` underneath.** Resolve `automation.*`/`script.*` entity ids via the entity registry's `unique_id`, and map `child_id` and `trace/contexts` results back to entity ids (falling back to `<domain>.<item_id>`). Missing entity → `not_found`; entity in states without a registry entry → `not_found` saying HA keeps no traces for it, with a hint to give it an `id`.

**Condensed trace runs, `last`, `--summary`, and `--context`.** Flatten HA's path-keyed trace map and sort steps by `timestamp` (preserving HA path order on ties). Rename to camelCase (`lastStep`, `templateErrors`, `notTriggered`, `execution`, `context`), drop `config`, `blueprint_inputs`, and `this` from `changed_variables`, and keep `trigger`. `last` resolves the newest run on the same session. `--summary` returns run metadata, `context`, `trigger`, `error`, and only errored/final steps for minimal token usage. `--context <id>` calls `trace/contexts` to resolve a context id to its `{ id, run }` and prints that trace run (or `not_found`).

**Shared time-window parser (`--since` / `--until`), sent to HA as UTC.** Used identically by `logbook` and `history`:
- `<n>s|m|h|d` is that duration before `now()`.
- `YYYY-MM-DD` is local midnight (built from parts, not `Date.parse`).
- `YYYY-MM-DDTHH:MM[:SS[.fff]]` with optional `Z` or `±HH:MM` parses as local time when offset is omitted.
- Rejects non-existent dates (e.g. February 31), future starts, or start >= end with `usage_error` before opening a connection. Default window is the last hour ending `now()`. `HactlContext` gains `now()` for deterministic clock tests.

**Compact history defaults.** `hactl history <entity-id>...` validates targets with `checkTargets` before querying and defaults to `significant_changes_only: true`, `minimal_response: true`, and `no_attributes: true` (overridable with `--all-changes`, `--attributes`, `--limit`) so sensor series do not flood agent context windows.

**`timeout` for trace, logbook, and history commands.** Add `trace/list`, `trace/get`, `trace/contexts`, `logbook/get_events`, and `history/history_during_period` to the `timeout` command set in `src/ws.ts` (10s). `logbook` and `history` add a hint to narrow the window or filter. Admin refusal on `trace/*` fails with `ha_error` (not `unauthorized`).

**Shared field naming across `history`, `logbook`, `traces`, and `watch`.** Point-in-time timestamps use `time` (ISO 8601 UTC), run spans use `start`/`finish`, HA causal identifiers use `context` (and `parentContext` in `watch`), and entity-scoped records use `id` (`history`, `watch`) while mixed-subject `logbook` entries use `entity`. Note: `--context <id>` on `logbook` and `traces` selects a Home Assistant event/trace context id, not a `hactl` connection profile (which `config/spec.md` forbids as a CLI flag).

**Redaction pipeline.**
- **Traces:** read `get_states` first (`collectSecrets`; abort if it fails) → hide `code` in each step's `result.params.service_data` → hide state of every `{ entity_id, state, attributes }` object via `redactState` → `hideSecrets` → `redactText` on `error` and `templateErrors` → `redactData` with token.
- **Logbook and History:** read `get_states` first → hide entry (and `cause`) `state` using current-attribute `redactState` (also hiding earlier values of password helpers) → `hideSecrets` → `redactText` on `message` / `cause.message` → `redactData` with token.

## Risks / Trade-offs

- [Current attributes judge historical state secrecy] → Accepted: rare for an entity to stop being a password field; reading full attribute history would defeat compact defaults.
- [A secret literal in an automation without a recognizable key/shape is printed] → Documented in `--help`, as for templates.
- [Overlap with `add-env-token` in `src/ws.ts`] → Different functions/requirements; rebase whichever lands second.
- [Overlap with `add-diagnostics` and `add-watch` on `queries` root `--help`] → Whichever change is archived last merges all read-only commands.
