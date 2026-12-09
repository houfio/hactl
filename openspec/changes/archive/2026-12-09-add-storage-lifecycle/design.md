# Design

## Context

`apply dashboard` saves bodies of listed storage dashboards with a body-only hash, refuses `--delete`, and uses `--if-absent` for a listed dashboard without a body. Rollback restores bodies but never metadata. Sync treats unlisted dashboards as unavailable and refuses dashboard tombstones. HA keeps dashboards and UI helpers in storage collections keyed by internal IDs, written with `<collection>/create|update|delete`; dashboard bodies are saved and cleared separately with `lovelace/config/save|delete`. YAML-defined dashboards and helpers come from HA's configuration and cannot be written through any API.

## Goals / Non-Goals

**Goals:**
- One write path (`apply`), one undo path (`rollback`) and one sync shape for every storage-backed kind, with the shared rules implemented once.
- Rules that later storage-backed kinds reuse without new decisions.

**Non-Goals:**
- YAML-mode dashboards, dashboard resources (hactl cannot deliver the card files they point to, and HACS registers resources for the cards it installs), the default dashboard, renaming a dashboard URL path (HA's update cannot change it), `allow_single_word`, config-entry helpers, helper state, and a helper's entity registry settings.

## Decisions

### Storage item lifecycle

1. **One hash per item** over everything `apply` can change, in canonical JSON, with absent parts as `null`. HA-generated internal IDs and read-only fields stay out, so a recreated item hashes the same as the one it replaces. Alternative: a hash per part (metadata, body); rejected because a delete needs one guard over both, and two flags for one item are easy to mix up.
2. **Guards.** Outside `--dry-run` a write needs exactly one of `--if-hash` (any existing item) or `--if-absent` (the item does not exist, which creates it). Absence is established only by a successful list read that lacks the item; a failed read is unavailable, never absent. Editor configs keep their optional `--if-hash`.
3. **Delete** is `apply <kind> <id> --delete --if-hash`: back up, delete, verify absence by a list read.
4. **Backups** are written before any write to an existing item and hold every part, so rollback restores exactly with `--if-hash` and recreates with `--if-absent`.
5. **Creates check collisions** with everything HA would serve under the same key (YAML-defined items, panels) at preview and immediately before writing, failing with `conflict`. This mirrors the existing rule that editor creates do not shadow YAML IDs.
6. **Read-only items** (YAML-defined, YAML mode) are listed and readable but every write fails with `conflict`.
7. **Multi-call writes are not atomic.** A failure after the first HA call reports what was verified, the item's current hash, and the command to finish; sync journals the operation as failed or unknown and the next plan proposes the rest from live state. No automatic undo.
8. **Sync kinds delegate** reads, comparison, guards and writes to the standalone adapter. Tombstones follow the existing ownership and approval rule, and pulling an HA-side removal requires `--accept-deletion`.
9. **One adapter shape.** Each kind supplies list, read, hash, normalize, create, update, delete and collision checks; `apply`, `rollback`, backups and sync are written once against that shape. Alternative: one code path per kind, as for editor configs; rejected because the kinds would repeat the guard, backup and journal logic.

### Dashboards

- **Metadata** is `{ title, icon, sidebar, requireAdmin }`, mapped to HA's `title`, `icon`, `show_in_sidebar` and `require_admin`. `mode` and the internal ID are not part of it.
- **Create** sends `lovelace/dashboards/create` with `mode: storage`, then saves the body when `--file` is given. `--title` is required, as in HA. The URL path must contain a hyphen; hactl never sends `allow_single_word`. The collision check reads `get_panels`, which covers built-in panels and YAML-mode dashboards.
- **Metadata-only update** sends `lovelace/dashboards/update` with the changed fields; `--clear-icon` sends `icon: null`. `--patch` stays body-only.
- **Rollback** restores metadata with an update, then the body with a save, or `lovelace/config/delete` when the backup has no body. A deleted dashboard is recreated, then given its body.
- **Recovery mode** refuses every dashboard write, not only body saves, because HA hides stored bodies and the hash could not be computed.
- **Sync metadata** lives in a required `meta` block on the dashboard's manifest entry, not in the YAML file. The file stays a plain body that `apply --file` also accepts, and the body's own `title` key keeps its meaning. Adopt and pull write `meta`; the semantic fingerprint covers `{ meta, body }`.
- **Sync absence**: an unlisted dashboard is confirmed absent only when the list read succeeds and recovery mode is off. A listed dashboard whose body disappeared is reported, never pulled, because a workspace cannot express a missing body.

### Helpers

- **One `helper` kind keyed by `<domain>.<id>`** instead of one kind per domain. Nine new kinds would crowd `apply` and `sync`; the domain prefix also keeps IDs unique across domains. The ID is the storage item ID, not the entity ID.
- **Deterministic IDs.** HA derives the ID from the name, checking UI and YAML items, so a create first sends the body with `name` set to the requested ID, which slugifies to itself, then updates the item to the real body when the name differs. This yields the requested item ID and the entity ID `<domain>.<id>`. IDs must match `^[a-z0-9]+(_[a-z0-9]+)*$` so slugifying cannot change them. Alternative: send the real name and fail when HA picks another ID; rejected because the result would depend on HA's slugify rules for every name.
- **Collision check** before creating: no storage item with the ID and no YAML helper, recognized by a `<domain>.<id>` state without a storage item. If HA still returns another ID, the command fails with `ha_error` naming the created ID and the `--delete` command that removes it.
- **JSON bodies** without `id`, like editor configs, because HA stores and returns JSON. An update replaces the whole item.
- **Normalization per domain.** HA fills defaults and rewrites some values (for example timer durations as `H:MM:SS`). The hash and sync fingerprints use the stored form; a desired body is normalized with each domain's documented defaults and formats before comparing. A read-back that still differs after normalization fails with `ha_error`, so a change in HA's rules surfaces instead of looping as drift.
- **Delete scope.** HA removes the entity registry entry with the item. Previews name that entity, and help states that rollback recreates the helper but not its registry settings.

## Risks / Trade-offs

- [Hashes, backups and sync manifests from earlier versions stop matching] → Documented as breaking. Commands refuse old artifacts with `usage_error` instead of guessing.
- [A two-call create or rollback stops halfway] → The error prints the live hash and the `apply --if-hash` command that finishes it; sync's next plan proposes the rest.
- [HA can change or add fields, defaults or formats] → Unknown fields are left untouched and excluded from hashes; helper read-backs fail loudly when normalization no longer matches.
- [Deleting a dashboard leaves links elsewhere; deleting a helper drops its registry settings] → Stated in previews and help.
- [Dashboard changes take effect only after a browser reload] → Help says read-back proves persistence, not rendering.
- [One large change stays open longer] → Tasks are grouped so the shared lifecycle and dashboards land first and stay testable on their own, before helpers.
