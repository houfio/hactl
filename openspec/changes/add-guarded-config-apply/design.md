# Design

## Context

- Home Assistant exposes UI-managed automation, script and scene configs over REST at `/api/config/automation/config/<id>`, `/api/config/script/config/<id>` and `/api/config/scene/config/<id>` (`GET`, `POST`, `DELETE`) using the same bearer token as `/api/config`.
- `hactl` already reads live entities, devices, areas, floors, labels and services over WebSocket (`src/resources.ts`), writes files atomically with `0700`/`0600` modes (`src/json-file.ts`), and redacts structured JSON (`src/redact.ts`).
- `apply` and `rollback` join `call` as commands that can change the instance. Every `get` command remains read-only; root help preserves other commands and their read/write distinctions.

## Goals / Non-Goals

**Goals:** safe, agent-friendly lifecycle for automations, scripts and scenes — static reference validation against the live instance, dry-run diffs, hash-based conflict detection, automatic local backups, and read-back verification.

**Non-Goals:** editing `configuration.yaml` over SSH (YAML-on-disk validation lives in `hactl check`), dashboard/Lovelace CRUD (can be a separate proposal once `apply` patterns are proven), managing YAML-defined read-only automations that HA does not expose via `/api/config/*/config/*`.

## Decisions

**Canonical JSON SHA-256 hashing.** Sort object keys recursively before hashing with Node's built-in `node:crypto` `createHash('sha256')`. This makes `hash` stable across key reorderings and requires zero external dependencies.

**JSON input first (no forced YAML dependency).** `hactl` has minimal runtime dependencies and outputs JSON everywhere. Accepting JSON in `--file <path|->` requires zero new dependencies and avoids YAML-specific pitfalls (e.g. `on`/`off` booleans, sexagesimal times). YAML support can be added later if needed.

**Pre-flight reference walker.** Walk the submitted config recursively looking for standard HA keys (`entity_id`, `area_id`, `device_id`, `floor_id`, `label_id`, `action`, `service`), ignoring any string containing `{{` or `{%`, and check every literal value against the live registries and service list fetched in one WebSocket session.

**Instance-bound backups in `$XDG_STATE_HOME/hactl/backups/`.** Each backup stores `{ backupId, context, url, kind, id, createdAt, config }` with mode `0600`. Binding both `context` and normalized `url` prevents `hactl rollback` from restoring a backup onto a different HA instance even if a context name was reused. Before writing a backup, `apply` verifies the raw config does not literally contain the active `hactl` token (failing with `ha_error` if it does), preserving `contexts/spec.md`'s no-token-to-files invariant.

**Shared HTTP transport.** Reuse the generalized `src/ha.ts` HTTP transport (bearer header, `redirect: 'error'`, 10-second timeout, source-aware 401/admin-refusal mapping) for `GET`/`POST`/`DELETE` on `/api/config/<kind>/config/<id>` instead of adding a second HTTP client.

## Risks / Trade-offs

- [`--if-hash` is client-side optimistic concurrency, not atomic server locking] → HA's REST config API does not support `If-Match` headers; document this narrow race window in `--help` while still catching stale agent edits cleanly via `conflict`.
- [HA accepts a write to an ID a YAML-defined automation, script or scene already uses and stores a duplicate definition] → `apply` refuses with `conflict` when a live entity of that kind carries the ID but no editor-managed config exists. Where HA does refuse a write with 404/405, surface it with a `hint:` explaining that `apply` manages UI/storage-backed configs (while `hactl check` validates YAML on disk).
- [Backup files contain the raw pre-edit config so rollback is lossless] → Written strictly with `0700` dir / `0600` file permissions, refused if the active token appears in the raw config, and never printed unredacted to stdout.
