# Proposal

## Why

An AI agent entering an unfamiliar Home Assistant instance today must dump every entity, device, area, floor, label and service across multiple `hactl get` calls and scan hundreds or thousands of JSON objects just to orient itself, find one entity by name, or see what depends on it. Adding a single-call instance overview, cross-resource search, relationship traversal and list-sizing flags cuts token usage and round-trips while keeping every read command strictly read-only and redacted.

## What Changes

- New `hactl overview`: prints a compact, single-call JSON snapshot of the active instance — HA version and state, entity counts per domain (with unavailable/unknown counts), counts of devices, areas, floors, labels and services, failed or retrying config entries (with redacted error reasons), and active Repairs issue counts.
- New `hactl search <query>`: case-insensitive token search across entities, devices, areas, floors, labels and services in one call, ranked by relevance, with `--type` (repeatable), `--limit` (default 20) and `--all` (include disabled entities/devices).
- New `hactl related <kind> <id>`: queries HA's `search/related` WebSocket API for an `entity`, `device`, `area`, `floor`, `label`, `automation`, `script` or `scene` and returns its related resource ids grouped by kind, so agents can inspect blast radius before acting.
- New list-bounding flags on `hactl get`: `--limit <n>` and `--count` on `entities`, `devices`, `areas`, `floors`, `labels` and `services`, plus `--state <state>` (e.g. `unavailable`, `on`) and `--search <text>` on `get entities`.
- Root `--help` lists `overview`, `search` and `related` among the read-only commands.
- **BREAKING** (for `ctx verify`): `hactl ctx verify` checks HTTP (and install type), WebSocket auth, and SSH (when configured) in fail-fast order, and prints `{ "http": true, "websocket": true }` (adding `"ssh": true` when configured) instead of `{ "version", "state" }`, leaving HA instance state reporting to `hactl overview`.

## Capabilities

### New Capabilities
- `discovery`: instance overview, cross-resource search, and relationship traversal (`overview`, `search`, `related`).

### Modified Capabilities
- `contexts`: extend `ctx verify` to check HTTP (and install type), WebSocket auth, and SSH in fail-fast order, printing `{ "http": true, "websocket": true, "ssh"?: true }` instead of HA version/state.
- `resources`: add `--state`, `--search`, `--limit` and `--count` to `hactl get` list commands.
- `services`: add `--limit` and `--count` to `hactl get services`.
- `queries`: list `overview`, `search` and `related` as read-only commands in the top-level help.
- `redaction`: cover `overview`, `search` and `related` outputs under the shared redaction guarantee.

## Impact

- New commands: `src/commands/overview.ts`, `src/commands/search.ts`, `src/commands/related.ts`, wired in `src/app.ts`.
- Updated `hactl ctx verify` command to run the WebSocket auth check after HTTP and return `{ http, websocket, ssh? }`.
- Shared list helpers in `src/commands/get/read.ts` and flags in `src/commands/get/*.ts`.
- New WebSocket calls: `config_entries/get`, `repairs/list_issues`, `search/related` (all read-only, parallelized over one `HaSession`).
- Root `--help`, `get --help`, and new command `--help` texts; unit tests in `tests/`.
- No new dependencies.
