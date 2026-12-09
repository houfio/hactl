# Proposal

## Why

`sync adopt` always writes the exported body to a fixed path at the workspace root (`<kind>-<id>.json`, `dashboard-<id>.yaml`, `custom_components/<domain>`). The manifest already accepts any relative path and `sync pull` keeps whatever path an entry has, so a repository organized into folders works, but only after moving every adopted file by hand and editing its manifest entry. During a migration that is one manual edit per adopted config.

## What Changes

- `hactl sync adopt <kind> <id> --path <relative-path>` writes the body file, or the component directory, at the given workspace-relative path and records it in the manifest entry. The usual path checks apply: inside the workspace, no symlinks, not already used, `.json` for JSON kinds and `.yaml`/`.yml` for dashboards.
- `hactl-sync.json` gains an optional top-level `layout` object mapping a sync kind to a path template with an `{id}` placeholder, for example `{ "automation": "automations/{id}.json" }`. Adopt uses it when `--path` is absent; kinds without a template keep today's default path. Adopt and pull preserve the `layout` when they rewrite the manifest.
- Existing entries are never moved; renaming stays a manual `git mv` plus a manifest edit. `--path` and `layout` only place new entries: `sync adopt --overwrite` and `sync pull` keep the entry's path, and `--path` with `--overwrite` is refused.

## Capabilities

### New Capabilities

### Modified Capabilities

- `git-sync`: The manifest may declare a layout, and adopt chooses the export path from `--path`, the layout or the default.

## Impact

Touches manifest parsing and writing (`sync-workspace.ts`), `exportConfig`/`exportLive` and `sync adopt` help. The manifest stays version 2; manifests without `layout` behave as before. Plans, baselines and apply are unchanged, since a path is already part of the input digest.
