# Proposal

## Why

`hactl registry` can change entity labels, aliases, icons and hidden state and area icons and aliases, and `hactl integration` can reload and delete config entries, but `hactl snapshot` records none of these, so `hactl diff` cannot verify hactl's own writes. Agents also lack reads they need to work with an instance: whether an entity is diagnostic, which device sits behind a bridge, which entities a voice assistant can control, and which blueprints exist with what inputs.

## What Changes

- Single entities in `get entities <id>` gain `aliases`, `icon` and `entityCategory`; single areas in `get areas <id>` gain `aliases` and `icon`.
- Device summaries gain `via` (the parent device's ID) and `entryType` (for service devices such as apps and Core).
- Add read-only `hactl get exposed-entities` and `hactl get blueprints [<domain>/<path>]`, the latter listing blueprints with their inputs from HA's API, without SSH.
- **BREAKING** Snapshots move to `schemaVersion: 3`: entities add `labels`, `aliases`, `hidden` and `icon`, areas add `aliases` and `icon`, devices add `via` and `entryType`, and a `configEntries` section is added. Older snapshots are refused by `hactl diff`.
- Snapshot help and spec list each section's fields explicitly instead of claiming they match `get` list fields.

## Capabilities

### New Capabilities

### Modified Capabilities

- `snapshots`: Version 3 with config entries and the fields hactl can change.
- `resources`: New entity, area and device fields, exposed entities and blueprints.

## Impact

Reads `config_entries/get`, `homeassistant/expose_entity/list` and `blueprint/list` over WebSocket, without SSH. Exposure settings and blueprint lists need an admin token. Persons, energy preferences, Assist pipelines, HA's UI categories and blueprint content stay out of scope.
