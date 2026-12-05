# Design

## Context

- `src/ha.ts` already implements `getJson` with `redirect: 'error'`, bearer auth, 10s timeout, and `unreachable`/`unauthorized`/`ha_error` mapping.
- `src/commands/logs.ts` already reads Core logs (and filters by `--integration`) over HTTP/WS and handles admin-only refusal (`ha_error`).
- `src/commands/get/read.ts` already provides `readHa`, `parseResult`, `printItems`, and `findById`.

## Goals / Non-Goals

**Goals:** expose HA's config entry health, Repairs issues, and config validation; provide a single-call `diagnose` bundle that degrades gracefully for non-admin tokens.

**Non-Goals:** reloading or deleting config entries, running Repairs fix flows, or editing `configuration.yaml` (all mutations are excluded to keep these commands strictly read-only).

## Decisions

**`POST /api/config/core/check_config` for `hactl check`.** Add a minimal `postJson` helper alongside `getJson` in `src/ha.ts` sharing the exact same redirect, timeout, auth and redaction rules. `check_config` is HA's canonical read-only config validator and requires no SSH.

**Composite `<domain>/<issue_id>` id for Repairs.** HA identifies a repair issue by the pair `(domain, issue_id)`. Joining them as `<domain>/<issue_id>` gives a stable, unique, sortable `id` matching `printItems` conventions across `hactl get`.

**Graceful log degradation in `diagnose`.** Core logs require an admin token, whereas entities, devices, config entries and repairs work for regular tokens or may only partially fail. Catching the admin-refused error on the log sub-fetch and setting `logsUnavailable: true` ensures `diagnose` still returns all other diagnostic context instead of aborting.

## Risks / Trade-offs

- [`check_config` can take longer than 10 seconds on large YAML configs] → Use a 30-second timeout for `check_config` specifically, failing with `timeout` if exceeded.
- [`diagnose` log snippet size] → Default to at most `--limit` (25) recent log lines (or error/warning lines in instance-wide mode) so the bundle stays compact for LLM context windows.
