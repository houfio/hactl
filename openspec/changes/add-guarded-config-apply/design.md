# Design

## Context

- Home Assistant exposes UI-managed automation, script and scene configs over REST at `/api/config/automation/config/<id>`, `/api/config/script/config/<id>` and `/api/config/scene/config/<id>` (`GET`, `POST`, `DELETE`) using the same bearer token as `/api/config`.
- `hactl` already reads live entities, devices, areas, floors, labels and services over WebSocket (`src/resources.ts`), writes files atomically with `0700`/`0600` modes (`src/json-file.ts`), and redacts structured JSON (`src/redact.ts`).
- `queries/spec.md` currently restricts instance mutations to `hactl call`; this proposal intentionally expands the mutating command set to `call`, `apply` and `rollback` while keeping every `get` command strictly read-only.

## Goals / Non-Goals

**Goals:** safe, agent-friendly lifecycle for automations, scripts and scenes — static reference validation against the live instance, dry-run diffs, hash-based conflict detection, automatic local backups, and read-back verification.

**Non-Goals:** editing `configuration.yaml` over SSH (YAML-on-disk validation lives in `hactl check` under `add-diagnostics`), dashboard/Lovelace CRUD (can be a separate proposal once `apply` patterns are proven), managing YAML-defined read-only automations that HA does not expose via `/api/config/*/config/*`.

## Decisions

**Canonical JSON SHA-256 hashing.** Sort object keys recursively before hashing with Node's built-in `node:crypto` `createHash('sha256')`. This makes `hash` stable across key reorderings and requires zero external dependencies.

**JSON input first (no forced YAML dependency).** `hactl` has minimal runtime dependencies and outputs JSON everywhere. Accepting JSON in `--file <path|->` requires zero new dependencies and avoids YAML-specific pitfalls (e.g. `on`/`off` booleans, sexagesimal times). YAML support can be added later if needed.

**Pre-flight reference walker.** Walk the submitted config recursively looking for standard HA keys (`entity_id`, `area_id`, `device_id`, `floor_id`, `label_id`, `action`, `service`), ignoring any string containing `{{` or `{%`, and check every literal value against the live registries and service list fetched in one WebSocket session.

**Context-bound backups in `$XDG_STATE_HOME/hactl/backups/`.** Each backup stores `{ backupId, context, kind, id, createdAt, config }` with mode `0600`. Binding `context` prevents `hactl rollback` from accidentally applying a backup from one home onto another.

## Risks / Trade-offs

- [Automations defined in hand-edited YAML files cannot be updated via `/api/config/automation/config/<id>`] → Surface HA's 404/405 error with a clear `hint:` explaining that `apply` manages UI/storage-backed configs.
- [Backup files contain the raw pre-edit config so rollback is lossless] → Written strictly with `0700` dir / `0600` file permissions and never printed unredacted to stdout.
