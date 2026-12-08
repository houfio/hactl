# Design

## Context

A snapshot is a baseline for `hactl diff`, used to verify the effect of changes. Its entities have their own field set; the help says other sections carry their `hactl get` list fields, but device snapshots already store `labels` and `disabled`, which only `get devices <id>` prints. `hactl registry` can change entity name, icon, area, labels, aliases, hidden and disabled state, device name, area, labels and disabled state, area name, floor, icon, aliases and labels, and every floor and label field. `hactl integration` reloads and deletes config entries.

## Goals / Non-Goals

**Goals:**
- A snapshot that can verify every change hactl itself makes to registries and config entries.
- `get` reads that agents need to understand an instance, each without SSH.

**Non-Goals:**
- Restoring from a snapshot or using it as a backup; persons (person entities already carry their trackers and user), energy preferences, Assist pipelines and HA's UI categories; blueprint content, which HA's API does not return.

## Decisions

- **Snapshot covers what hactl can change.** Entities add `labels`, `aliases`, `hidden` and `icon`; areas add `aliases` and `icon`; `configEntries` adds `id`, `domain`, `title`, `state` and `disabled`. Alternative: capture every readable registry field or HA store; rejected because fields nothing in hactl changes make snapshots larger without making diffs more useful.
- **Device `via` and `entryType` enter the snapshot** because devices carry their `get` fields, not because hactl changes them. They are set by integrations and rarely change, so they add no noise.
- **Explicit field lists per section** in the spec and help. Each field is also printed by a `get` command, so a reported change can be inspected. Config entries leave out `reason`, whose text varies between failures, and `source`, which never changes.
- **Scoping.** A scoped snapshot keeps the config entries of its entities and devices. An unscoped snapshot holds every entry.
- **`entityCategory` is read-only information** for agents choosing entities; it is not in snapshots because integrations set it.
- **Exposed entities** list only entities exposed to at least one assistant, as `{ id, assistants }` with HA's assistant names (`conversation`, `cloud.alexa`, `cloud.google_assistant`). They are not in snapshots: hactl cannot change exposure, and the read needs an admin token, which would make non-admin snapshots fail.
- **Blueprints** come from `blueprint/list` per domain (`automation`, `script`, `template`). The list holds `{ id, name, domain }` with `id` as `<domain>/<path>`, plus `error` for a blueprint HA cannot load; a single blueprint adds its description, inputs, source URL and author from the same metadata. No SSH, no content.

## Risks / Trade-offs

- [Version 2 snapshots stop working] → Documented as breaking; diff fails with `usage_error` naming the version.
- [A config entry that keeps retrying shows `state` changes between snapshots] → That is a real health change worth reporting.
