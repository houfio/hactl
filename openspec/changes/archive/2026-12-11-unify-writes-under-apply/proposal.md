# Proposal

## Why

Writes are spread over six commands (`apply`, `registry`, `integration`, `components`, `rollback`, `query`) that each built their own preview, mandatory guard, private backup, rollback and recovery rules. That makes the CLI large and hard to learn, and it gives `sync` nothing uniform to wrap. One write verb with one set of rules covers the same ground: Git or a `get` before the change is the backup.

## What Changes

- **BREAKING** `hactl apply <kind> <id>` becomes the only write command for stored configuration. Kinds: `automation`, `script`, `scene`, `helper`, `dashboard`, `area`, `floor`, `label`, `entity` and `device` (update only), `integration` (delete only) and `component` (custom component tree over SSH).
- **BREAKING** `--file` accepts one YAML 1.2 or JSON mapping for every kind. Dashboard metadata (`title`, `icon`, `sidebar`, `requireAdmin`) moves into the file next to `config`; the `--title`, `--icon`, `--clear-icon`, `--sidebar`, `--require-admin` flags and `--patch` are removed.
- **BREAKING** `--if-hash` becomes optional for every kind and `--if-absent` is removed. `--dry-run` previews every kind with the same output shape.
- **BREAKING** Remove local backups and `hactl rollback`.
- **BREAKING** Remove `hactl registry` (now `apply area|floor|label|entity|device`), `hactl integration` (reload is `hactl call homeassistant.reload_config_entry`, delete is `apply integration <entry-id> --delete`) and `hactl components` (push is `apply component <domain> --dir <path>`, reading is `get components`).
- **BREAKING** Remove `hactl query`: `hactl call` asks for the response of a service that requires one and prints it.
- **BREAKING** Remove the per-context `components` allowlist and `ctx set --component`/`--no-components`. A component push always mirrors the local tree exactly, removing live files the tree omits.
- Reference checks, YAML-definition collision checks and read-back verification stay, uniformly for every kind.
- `get` reads automations, scripts, scenes, helpers and dashboards in exactly the form `apply --file` accepts, and gains `get components`.

## Capabilities

### New Capabilities

- `apply`: one previewable, optionally hash-guarded, read-back-verified write command for every editable kind.

### Modified Capabilities

- `resources`: gains the `get` reads for automations, scripts, scenes, dashboards, helpers and custom components.
- `services`: `call` handles services that require a response.
- `cli`: command classification without `registry`, `integration`, `components`, `rollback` and `query`.
- `contexts`: no `components` allowlist; the state folder no longer holds backups or component locks.
- `connections`: admin-refusal examples name `apply` instead of removed commands; HTTP, WebSocket and SSH requirements consolidate (12 to 6) without other behavior change.
- `config-workflows`, `dashboard-commands`, `helper-commands`, `custom-component-commands`, `registry-mutations`, `integration-lifecycle`, `queries`: every requirement removed or moved; the capabilities are retired.

## Impact

- Code: `src/commands/apply.ts` grows kind adapters for registry, integration and component writes; `registry.ts`, `integration.ts`, `components.ts` (command), `rollback.ts`, `query.ts` and backup code in `config-store.ts`, `storage-items.ts`, `dashboards.ts`, `helpers.ts` and `components.ts` go. `sync` keeps working on its own adapters until `sync-as-apply-wrapper`.
- Tests: registry, integration, components, rollback and query tests fold into apply tests.
- Second of five ordered changes; depends on `remove-redaction`.
