# Proposal

## Why

Several read commands repackage what other commands already return (`diagnose` bundles `get`, `related`, `repairs` and `logs`; `snapshot`/`diff` duplicate `get` plus Git or `sync`), and some reads are rarely needed (`get blueprints`, `get exposed-entities`, `search --all`). The contexts spec also describes one selectable setting through a general "settings layers" model that is heavier than the behavior it specifies.

## What Changes

- **BREAKING** Remove `hactl diagnose`, including `--diagnostics`.
- **BREAKING** Remove `hactl snapshot` and `hactl diff`, including `diff --exit-code` status 2.
- **BREAKING** Remove `hactl get blueprints` and `hactl get exposed-entities`.
- **BREAKING** Remove `hactl search --all`.
- **BREAKING** Remove `unavailableEntities`, `recentErrors` and `--limit` from `hactl overview`.
- Restate context selection as two requirements (selection order and the settings files) instead of four layered-settings requirements; behavior is unchanged.
- Consolidate the `contexts`, `resources` and `diagnostics` requirements into fewer, broader ones (24 to 15, 17 to 9, 5 to 4); details stay documented in `--help`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `snapshots`: every requirement removed; the capability is retired.
- `diagnostics`: the `diagnose` bundle requirements and the duplicate list-bounds rule are removed; integrations, repairs and `check` stay.
- `resources`: exposed-entity and blueprint reads removed; entity, registry and list requirements consolidated.
- `discovery`: `search` loses `--all`; `overview` loses its health lists.
- `cli`: command classification and exit statuses without `diagnose`, `snapshot` and `diff`.
- `contexts`: settings-layer requirements replaced by "Context selection" and "Settings files"; file, list/delete, selection, verify and entry requirements consolidated.

## Impact

- Code: `src/commands/diagnose.ts`, `snapshot.ts`, `diff.ts`, `src/snapshot.ts`, `src/commands/get/blueprints.ts`, `get/exposed-entities.ts`, the `--all` path in `search.ts`, and their tests.
- Third of five ordered changes; depends on `unify-writes-under-apply`.
