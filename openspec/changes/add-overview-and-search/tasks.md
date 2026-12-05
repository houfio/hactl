# Tasks

## 1. Shared list helpers and `get` flags

- [ ] 1.1 Add `--limit` and `--count` flag definitions and validation/output helper in `src/commands/get/read.ts`; wire into `entities.ts`, `devices.ts`, `areas.ts`, `floors.ts`, `labels.ts` and `services.ts`; reject `--limit`/`--count` with positional `<id>`
- [ ] 1.2 Add `--state` and `--search` filters to `src/commands/get/entities.ts`; verify combined filtering, `--limit`, and `--count` in `tests/get.test.ts`

## 2. `hactl overview`

- [ ] 2.1 Add ArkType schemas for `get_config`, `config_entries/get` and `repairs/list_issues` in `src/resources.ts`
- [ ] 2.2 Implement `src/commands/overview.ts` aggregating version/state, resource counts, per-domain total/unavailable/unknown counts, unhealthy integrations (with redacted reasons), and repairs counts; handle missing `repairs/list_issues` gracefully; register in `src/app.ts`
- [ ] 2.3 Add unit tests in `tests/overview.test.ts` covering healthy instances, failed integrations, redaction, and SSH-free execution

## 3. `hactl search` and `hactl related`

- [ ] 3.1 Implement `src/commands/search.ts` with `--type`, `--limit` (default 20), `--all`, deterministic token ranking, and redaction; register in `src/app.ts`
- [ ] 3.2 Implement `src/commands/related.ts` wrapping WebSocket `search/related` with kind validation, sorted output arrays, and `not_found` handling; register in `src/app.ts`
- [ ] 3.3 Add unit tests in `tests/search.test.ts` and `tests/related.test.ts`

## 4. Update `hactl ctx verify`

- [ ] 4.1 Extend `ctx verify` to open and authenticate a WebSocket connection (and close it) after the HTTP/install checks and before SSH checks, failing fast with existing connection error codes
- [ ] 4.2 Update `ctx verify` stdout to print `{ "http": true, "websocket": true }` (plus `"ssh": true` when `ssh` is configured) instead of `{ "version", "state" }`, and update `ctx verify --help` and tests

## 5. Help and verification

- [ ] 5.1 Update root `--help` in `src/app.ts` to list `overview`, `search` and `related` as read-only commands, and update `get` subcommand `--help` texts; verify in `tests/help.test.ts`
- [ ] 5.2 Run `npm run check` and verify all tests pass

## Workflow follow-up

- Archive the change after review.
