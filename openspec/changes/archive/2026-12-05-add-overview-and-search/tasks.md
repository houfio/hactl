# Tasks

## 1. Shared list helpers and `get` flags

- [x] 1.1 Reuse the existing `--limit` and `--count` helpers (`listFlags`, `checkListFlags`, `applyLimit`) in `src/commands/get/read.ts` and wire them into `entities.ts`, `devices.ts`, `registries.ts` (areas, floors and labels) and `services.ts` (`integrations.ts` and `repairs.ts` already use them); reject `--limit`/`--count` with positional `<id>`
- [x] 1.2 Add `--state` and `--search` filters to `src/commands/get/entities.ts`; verify combined filtering, `--limit`, and `--count` in `tests/get.test.ts`

## 2. `hactl overview`

- [x] 2.1 Add an ArkType schema for WebSocket `get_config` in `src/resources.ts`, reusing the existing `configEntries`, `repairIssues`, `relatedResult` schemas and mappers already shipped for diagnostics
- [x] 2.2 Implement `src/commands/overview.ts` aggregating version/state, resource counts, per-domain total/unavailable/unknown counts, unhealthy integrations (with redacted reasons), and repairs counts; handle missing `repairs/list_issues` gracefully; register in `src/app.ts`
- [x] 2.3 Add unit tests in `tests/overview.test.ts` covering healthy instances, failed integrations, redaction, and SSH-free execution

## 3. `hactl search` and `hactl related`

- [x] 3.1 Implement `src/commands/search.ts` with `--type`, `--limit` (default 20), `--all`, deterministic token ranking, and redaction; register in `src/app.ts`
- [x] 3.2 Implement `src/commands/related.ts` wrapping WebSocket `search/related` with kind validation, sorted output arrays, and `not_found` handling; register in `src/app.ts`
- [x] 3.3 Add unit tests in `tests/search.test.ts` and `tests/related.test.ts`

## 4. Update `hactl ctx verify`

- [x] 4.1 Extend `ctx verify` to open and authenticate a WebSocket connection (and close it) after the HTTP/install checks and before SSH checks, failing fast with existing connection error codes
- [x] 4.2 Update `ctx verify` stdout to print `{ "http": true, "websocket": true }` (plus `"ssh": true` when `ssh` is configured) instead of `{ "version", "state" }`, and update `ctx verify --help` and `tests/verify.test.ts` (preserving existing `HACTL_TOKEN` and redaction tests)

## 5. Help and verification

- [x] 5.1 Update root `--help` in `src/app.ts` to list `overview`, `search` and `related` as read-only commands, and update `get` subcommand `--help` texts; verify in `tests/help.test.ts`
- [x] 5.2 Run `npm run check` and verify all tests pass

## Workflow follow-up

- Archive the change after review.
