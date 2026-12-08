# Proposal

## Why

hactl can replace and restore the body of an existing storage dashboard, but creating, renaming or deleting dashboards and creating UI helpers still need HA's UI. A repository that keeps this configuration in Git cannot set up a new instance or express removals. YAML-mode dashboards have no write path through HA's API at all, so storage mode is the only way to manage dashboards without host file access.

## What Changes

- `hactl apply dashboard` manages whole storage dashboards: `--if-absent` with `--title` creates one (saving a body when `--file` is given), `--title`, `--icon`, `--clear-icon`, `--sidebar`/`--no-sidebar` and `--require-admin`/`--no-require-admin` update its metadata, and `--delete` removes it after a backup. `get dashboards <url-path>` shows the metadata.
- **BREAKING** One dashboard hash covers metadata and body (`null` when HA has none). A first body save on a listed dashboard now uses `--if-hash`; `--if-absent` means only that the dashboard does not exist.
- Add `hactl get helpers` and a `helper` kind for `apply`, keyed by `<domain>.<id>` with JSON bodies, for `input_boolean`, `input_button`, `input_datetime`, `input_number`, `input_select`, `input_text`, `counter`, `timer` and `schedule`. Creates yield exactly the requested ID and entity ID.
- Both follow one lifecycle: `--if-absent` creates, `--if-hash` replaces, `--delete` removes after a backup, `hactl rollback` restores exactly or recreates, and YAML-defined items are read-only.
- **BREAKING** Sync dashboard entries carry a required `meta` block (manifest version bump). Sync creates and deletes dashboards, and adds a `helper` kind, with deletes through approved tombstones and HA-side removals pulled only with `--accept-deletion`.

## Capabilities

### New Capabilities

- `helper-commands`: Reading and guarded create, replace, delete and rollback of UI-created helpers.

### Modified Capabilities

- `dashboard-commands`: Create, metadata, delete, one hash over metadata and body, backups and rollback for whole dashboards.
- `config-workflows`: The `--file`/`--delete` input rule is scoped to automations, scripts and scenes.
- `git-sync`: Dashboard metadata, creates and tombstones, and the helper kind.

## Impact

Touches the dashboard adapter, `apply`, `get`, `rollback` and sync, and adds a helper adapter. Uses `lovelace/dashboards/*`, `lovelace/config/delete`, `get_panels` and the helper domains' `<domain>/list|create|update|delete` WebSocket commands. Existing dashboard hashes, backups and sync manifests stop matching. YAML-mode dashboards, dashboard resources, the default dashboard, and config-entry helpers (template, group and others) stay out of scope.
