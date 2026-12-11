# Design

## Context

After `unify-writes-under-apply`, every syncable kind (automation, script, scene, helper, dashboard, component) has an `apply` adapter that parses a file, reads live state, diffs, checks references, writes and verifies, and a `get` read that prints the same file form. The current sync engine duplicates all of that with its own adapters, state and recovery. See proposal.md for why it goes.

## Goals / Non-Goals

**Goals:**
- Sync is a thin loop: discover files and lock entries, map them to `apply` operations, run them in order.
- Everything a push needs is in the workspace, so a fresh clone works without setup.

**Non-Goals:**
- Detecting HA-side edits made since the last pull (no baselines).
- Syncing areas, floors, labels, entities, devices or integrations: HA picks area, floor and label IDs, and the others cannot be created or deleted.
- Running Git, reloading or restarting HA.

## Decisions

- **Reuse the adapters in-process, not by spawning `hactl`.** Sync calls the same adapter functions `apply` and `get` use, so behavior is identical without process overhead or output parsing. Alternative: shell out to `hactl apply`; rejected for speed and error handling, while keeping the "sync = apply over files" contract in the spec.
- **Lock holds IDs only.** No hashes or timestamps, so the lock changes only when ownership changes and rarely conflicts in Git merges. Alternative: store last-pushed hashes to detect UI edits; rejected because it brings baselines back.
- **Lock is rewritten after each verified operation.** A push that stops halfway leaves an accurate lock; rerunning push continues from there. This replaces journals and recovery.
- **Preflight in two passes.** Pass one parses all files and reads all needed live state; pass two runs every pre-write check with a set of "will exist" entity IDs (`<domain>.<id>` for helpers, `script.<id>` for scripts) added to the known entities. Automations and scenes get entity IDs from their names, so references to newly created ones are not predicted; `--allow-unknown-refs` covers that case.
- **Order.** Helpers, scripts, scenes, automations, dashboards, components for creates and updates, then deletes in reverse, so references point at things that already exist and nothing is deleted while a new item still depends on it.
- **File names map to IDs directly.** Kind folder plus file stem is the ID (`helpers/input_boolean.guest_mode.yaml` → `input_boolean.guest_mode`). Only `.yaml` files are valid, so there is exactly one path per ID.
- **Dashboard file holds metadata and body.** `{ title, icon, sidebar, requireAdmin, config }`, the same form `get dashboards <path>` prints and `apply dashboard` accepts.

## Risks / Trade-offs

- [Push overwrites UI edits that were not pulled] → Help and README recommend `sync pull`, `git diff` and `sync push --dry-run`; `--dry-run` shows every overwrite.
- [Pushing a workspace to the wrong instance] → Recommend a committed `.hactl.json`; the preview shows the target's diffs before any write.
- [A hand-edited lock that drops an ID leaves that item in HA unmanaged] → That is the intended way to stop managing an item; documented in help.
- [Pull writes credentials such as webhook IDs into the repository] → Accepted with `remove-redaction`; help notes that storage configs cannot use `!secret`.

## Migration Plan

None. Old `hactl-sync.json` workspaces and the `sync/` state folder are not migrated; rebuild a workspace with `hactl sync pull <kind> <id>`.
