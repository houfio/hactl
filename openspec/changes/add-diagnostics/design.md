# Design

## Context

- `src/ha.ts` has `getJson`, used for `GET /api/config`. It sends the token as a bearer header, refuses redirects (`redirect: 'error'`), has a 10-second timeout, and maps 401 to `unauthorized`.
- `hactl logs` already reads Core logs (and filters by `--integration`) and gets past one 401 ambiguity: once `/api/config` accepted the token, a 401 on a later request means the user is not an admin.
- `src/commands/get/read.ts` already provides `readHa`, `parseResult`, `printItems`, and `findById`.
- From Home Assistant's source:
  - `POST /api/config/core/check_config` belongs to the `config` integration and needs an admin (401 otherwise). It answers `{ result: "valid" | "invalid", errors: string | null, warnings: string | null }`. Errors and warnings are each one text, one message per line, and a message can span several lines.
  - The check validates YAML configuration from disk (includes, packages, `!secret`), not UI-managed config entries. There is no WebSocket command for it.
  - `homeassistant.reload_all` and `homeassistant.restart` run the same check first; `<domain>.reload` (e.g. `automation.reload`) does not.

## Goals / Non-Goals

**Goals:** expose HA's config entry health, Repairs issues, and YAML config validation (`hactl check` chainable before `call`); provide a single-call `diagnose` bundle that degrades gracefully for non-admin tokens.

**Non-Goals:**
- A reload or restart command, or a flag that applies configuration. `call` stays the mutating command for reloads/restarts, and `check --help` points to it.
- Reloading or deleting config entries, running Repairs fix flows, checking YAML from local disk or over SSH, or parsing HA's check error text into a structure.

## Decisions

**REST after `GET /api/config` for `hactl check`.** Fetching `/api/config` first tests the token (so a 401 from `check_config` can only mean a non-admin token, failing with `ha_error` rather than `unauthorized`) and gives loaded components (so a missing `config` integration fails with `ha_error` naming `config` instead of a bare 404).

**Generalize `getJson` instead of adding a second fetch path.** Add method and per-request timeout parameters to `getJson` in `src/ha.ts`, keeping one place that guarantees the bearer token only goes to the context's URL with `redirect: 'error'`. The caller handles a 401 from `check_config` itself.

**Invalid config is a failure (`config_invalid`), not an output.** Exit code 1 with empty stdout and message `the configuration is not valid:` followed by HA's redacted error text (and a hint to fix and re-run `hactl check`), so `hactl check && hactl call homeassistant.reload_all --wait 0` works directly. Warnings are printed only on success (`{ "valid": true, "warnings": "<text>" }`, omitted when null/empty) without splitting multiline messages.

**60-second timeout for `check_config`, reported as `timeout`.** Loading every integration's schema can exceed 10 seconds on small hardware; `/api/config` keeps 10 seconds.

**Composite `<domain>/<issue_id>` id for Repairs.** HA identifies a repair issue by `(domain, issue_id)`. Joining them as `<domain>/<issue_id>` gives a stable, unique, sortable `id` matching `printItems` conventions across `hactl get`.

**Graceful sub-read degradation in `diagnose`.** Core logs require an admin token, and older or restricted instances may refuse or lack `repairs/list_issues`, `config_entries/get`, or `search/related`. Catching permission/unsupported errors per sub-read, omitting that section, and recording its name in `unavailable` (omitted when empty) guarantees deterministic partial diagnostics instead of aborting.

**Shared health and related-resource helpers.** `diagnose` shares the exact same unhealthy-integration predicate (`state !== "loaded"` and not user-disabled), `repairs/list_issues` mapper, and `search/related` normalizer in `src/resources.ts` as `add-overview-and-search`.

**Redaction.** `check` redacts errors and warnings with `redactText` (HA can quote `!secret` lines). `get integrations`, `get repairs` and `diagnose` run through `redactData` (and `redactText` for log lines).

## Risks / Trade-offs

- [The `add-env-token` change modifies the same `connections` requirement, "Rejected token"] → Whichever change is archived second must merge both edits into that requirement.
- [A secret HA quotes in a check error without a recognizable name or shape is printed] → Documented in `check --help`, as for `logs`.
- [`diagnose` log snippet size] → Default to at most `--limit` (25) recent log lines (or error/warning lines in instance-wide mode) so the bundle stays compact for LLM context windows.
- [A valid `check` does not guarantee a working reload] → Say in `check --help` that it covers YAML only, not integration runtime setup; point to `hactl diagnose` for runtime health.
